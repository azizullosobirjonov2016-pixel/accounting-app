# Dasturni shu kompyuterda doimiy server qilib o'rnatadi: kompyuter yonganda o'zi ishga tushadi, korxona tarmog'idagi
# boshqa kompyuterlar https://KOMPYUTER-NOMI:5000 manzilida kiradi. install-server.bat orqali, administrator huquqi bilan ishlaydi.
# Yangi versiyani o'rnatish ham shu bilan. Baza, zaxiralar va sertifikat saqlanib qoladi.
# O'chirish: install-server.bat -Remove (ma'lumotlarga tegmaydi).

param(
    [string]$RunAsUser = "$env:USERDOMAIN\$env:USERNAME",
    [int]$Port = 5000,
    [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$taskName = 'AccountingServer'
$ruleName = 'Accounting Server (LAN)'
$app = Split-Path -Parent $PSScriptRoot
$env:Path = "C:\Program Files\nodejs;$env:Path"
# Tayyor paketdagi Node.js bo'lsa, kompyuterdagidan oldin shu ishlatiladi
$bundledNode = Get-ChildItem (Join-Path $app 'runtime\node-v*\node.exe') -ErrorAction SilentlyContinue |
    Sort-Object { [version]($_.Directory.Name -replace '^node-v', '') } | Select-Object -Last 1
if ($bundledNode) { $env:Path = $bundledNode.DirectoryName + [IO.Path]::PathSeparator + $env:Path }

function Stop-Server {
    if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
        Stop-ScheduledTask -TaskName $taskName
        Start-Sleep -Seconds 2
    }
}

# .env dagi bitta qatorni yangilaydi, qolganiga tegmaydi
function Set-EnvValue([string]$Key, [string]$Value) {
    $file = Join-Path $app '.env'
    $lines = @()
    if (Test-Path $file) { $lines = @([IO.File]::ReadAllLines($file) | Where-Object { $_ -notmatch "^\s*$Key\s*=" }) }
    [IO.File]::WriteAllLines($file, [string[]]($lines + "$Key=$Value"))
}

function Invoke-Checked([string]$What, [scriptblock]$Command) {
    & $Command
    if ($LASTEXITCODE -ne 0) { throw "$What bajarilmadi (kod $LASTEXITCODE)" }
}

if ($Remove) {
    Stop-Server
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
    Remove-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
    Write-Host "Server avtomatik ishga tushmaydi va tarmoqqa yopildi. Ma'lumotlar joyida: $app"
    exit 0
}

$node = if ($bundledNode) { $bundledNode.FullName } else { (Get-Command node -ErrorAction SilentlyContinue).Source }
if (-not $node) { throw "Node.js topilmadi. https://nodejs.org dan o'rnatib, qayta urining." }
Set-Location $app

Write-Host "1/6 Eski server to'xtatilmoqda..."
Stop-Server
$busy = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($busy) {
    $owner = (Get-Process -Id $busy.OwningProcess -ErrorAction SilentlyContinue).ProcessName
    throw "$Port-port band ($owner). run.bat oynasi ochiq bo'lsa, uni yoping va qayta urining."
}

Write-Host "2/6 Kutubxonalar o'rnatilmoqda..."
# Tayyor paket kutubxonalari faqat aynan shu package.json uchun yig'ilgan bo'lsa ishlatiladi, internet kerak emas
$libs = Join-Path $app ('runtime/libs-' + (Get-FileHash (Join-Path $app 'package.json')).Hash.Substring(0, 12))
if (Test-Path $libs) {
    robocopy $libs (Join-Path $app 'node_modules') /MIR /R:3 /W:2 /NFL /NDL /NJH /NJS | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Kutubxonalar ko'chirilmadi (robocopy kodi $LASTEXITCODE)" }
} else {
    Invoke-Checked 'npm install' { npm install --omit=dev --no-audit --no-fund }
    # cmd orqali: Windows PowerShell'da xato oqimini yo'naltirish skriptni to'xtatib qo'yadi, eski npm esa bu buyruqni bilmaydi
    cmd /c "npm approve-scripts --allow-scripts-pending >nul 2>&1"
    # sqlite3 yuklanishini tekshiramiz: aks holda server jimgina ishga tushmay qoladi
    cmd /c "node -e require('sqlite3') >nul 2>&1"
    if ($LASTEXITCODE -ne 0) { npm rebuild sqlite3 }
}
Invoke-Checked 'sqlite3 tekshiruvi' { node -e "require('sqlite3')" }

Write-Host "3/6 HTTPS sertifikati..."
Invoke-Checked 'Sertifikat' { node scripts/make-cert.js cert }
Set-EnvValue 'PORT' $Port
Set-EnvValue 'HTTPS_KEY' 'cert/server.key'
Set-EnvValue 'HTTPS_CERT' 'cert/server.cer'
Set-EnvValue 'HTTP_REDIRECT_PORT' '80'
# start-online.bat (Cloudflare Tunnel) shu portga ulanadi, u faqat shu kompyuter ichida ochiq
Set-EnvValue 'LOCAL_HTTP_PORT' '5001'
Set-EnvValue 'TRUST_PROXY' 'loopback'
Import-Certificate -FilePath (Join-Path $app 'cert\server.cer') -CertStoreLocation Cert:\LocalMachine\Root | Out-Null

Write-Host "4/6 Tarmoqqa ruxsat (faqat korxona ichki tarmog'i)..."
Remove-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port, 80 -RemoteAddress LocalSubnet -Program $node | Out-Null
$blocked = Get-NetFirewallApplicationFilter -Program $node -ErrorAction SilentlyContinue | Get-NetFirewallRule |
    Where-Object { $_.Action -eq 'Block' -and $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' }
if ($blocked) {
    Write-Warning "Windows himoyasida Node.js ni taqiqlagan qoida bor: $($blocked.DisplayName -join ', '). Boshqa kompyuterlar kira olmasa, shu qoidani o'chiring."
}

Write-Host "5/6 Avtomatik ishga tushish..."
# Tok tarmog'ida turganda kompyuter uxlab qolmasin, aks holda hammada dastur uziladi
powercfg /change standby-timeout-ac 0
$action = New-ScheduledTaskAction -Execute $node -Argument 'server.js' -WorkingDirectory $app
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -RestartCount 100 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
$startsWhen = "kompyuter yonganda"
try {
    # S4U: foydalanuvchi tizimga kirmagan bo'lsa ham ishlaydi, parol saqlanmaydi
    Register-ScheduledTask -TaskName $taskName -Action $action -Settings $settings -Force `
        -Trigger (New-ScheduledTaskTrigger -AtStartup) `
        -Principal (New-ScheduledTaskPrincipal -UserId $RunAsUser -LogonType S4U -RunLevel Limited) | Out-Null
} catch {
    Write-Warning "Kompyuter yonishi bilan ishga tushirib bo'lmadi: $($_.Exception.Message)"
    $startsWhen = "$RunAsUser Windows'ga kirganda"
    Write-Warning "Server $RunAsUser Windows'ga kirgandan keyin ishga tushadigan qilindi."
    Register-ScheduledTask -TaskName $taskName -Action $action -Settings $settings -Force `
        -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $RunAsUser) `
        -Principal (New-ScheduledTaskPrincipal -UserId $RunAsUser -LogonType Interactive -RunLevel Limited) | Out-Null
}
Start-ScheduledTask -TaskName $taskName

Write-Host "6/6 Tekshirilmoqda..."
$check = "require('https').get({host:'localhost',port:$Port,ca:require('fs').readFileSync('cert/server.cer')},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"
$ready = $false
for ($i = 0; $i -lt 20 -and -not $ready; $i++) {
    Start-Sleep -Seconds 1
    node -e $check
    $ready = $LASTEXITCODE -eq 0
}
if (-not $ready) { throw "Server javob bermadi. Sababini ko'rish uchun shu papkada 'node server.js' ni ishga tushiring: $app" }

$name = $env:COMPUTERNAME.ToLower()
Write-Host ""
Write-Host "TAYYOR. Server ishlayapti va $startsWhen o'zi ishga tushadi." -ForegroundColor Green
Write-Host "  Manzil: https://${name}:$Port"
Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notmatch '^(127|169\.254)\.' } |
    ForEach-Object { Write-Host "  yoki:   https://$($_.IPAddress):$Port" }
Write-Host ""
Write-Host "Boshqa kompyuterlarga bir marta shu faylni o'rnating (brauzer ogohlantirmasligi uchun):"
Write-Host "  $(Join-Path $app 'cert\server.cer')"
