# Dasturni Cloudflare Tunnel orqali internetda ochadi. Avval install-server.bat bilan server o'rnatilgan bo'lishi kerak.
# Tokensiz: vaqtinchalik manzil (har safar yangi, oyna yopilsa o'chadi), Cloudflare hisobi va domen kerak emas.
# -Token <token>: o'z domeningizdagi doimiy tunnel, Windows xizmati bo'lib o'rnatiladi. O'chirish: -Remove

param(
    [string]$Token,
    [switch]$Remove,
    [int]$LocalPort = 5001
)

$ErrorActionPreference = 'Stop'
$local = "http://127.0.0.1:$LocalPort"
$service = $Token -or $Remove
# Xizmat SYSTEM huquqida ishlaydi, shuning uchun uning fayli oddiy foydalanuvchi o'zgartira olmaydigan joyda turadi
$dir = Join-Path $(if ($service) { $env:ProgramFiles } else { $env:LOCALAPPDATA }) 'cloudflared'
$exe = Join-Path $dir 'cloudflared.exe'

if ($service) {
    $me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw "Buyruq oynasini administrator nomidan oching va qayta urining." }
}
if ($Remove) {
    & $exe service uninstall
    if ($LASTEXITCODE -ne 0) { throw "Tunnel o'chirilmadi (kod $LASTEXITCODE)" }
    Write-Host "Doimiy tunnel o'chirildi, dastur internetda ochilmaydi."
    exit 0
}

# Bo'sh so'rov hech narsa yaratmaydi: 403 - rahbar hisobi bor, 400 - baza bo'sh
$status = 0
try {
    Invoke-WebRequest -Uri "$local/api/auth/register" -Method Post -Body '{}' -ContentType 'application/json' -UseBasicParsing | Out-Null
} catch {
    if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode }
}
if ($status -eq 0) { throw "Server topilmadi ($local). Avval install-server.bat ni ishga tushiring." }
if ($status -ne 403) { throw "Avval https://localhost:5000 da rahbar hisobini oching: aks holda uni internetdan birinchi kirgan odam ochib oladi." }

$bundled = Join-Path (Split-Path -Parent $PSScriptRoot) 'runtime/cloudflared.exe'
if (-not (Test-Path $exe) -and (Test-Path $bundled)) {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    Copy-Item $bundled $exe
}
if (-not (Test-Path $exe)) {
    Write-Host "cloudflared yuklab olinmoqda (Cloudflare dasturi)..."
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $ProgressPreference = 'SilentlyContinue'
    Invoke-WebRequest -Uri 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' -OutFile "$exe.part" -UseBasicParsing
    Move-Item -Force "$exe.part" $exe
}

if ($Token) {
    & $exe service install $Token
    if ($LASTEXITCODE -ne 0) { throw "Tunnel o'rnatilmadi (kod $LASTEXITCODE). Eskisi bo'lsa, avval -Remove bilan o'chiring." }
    Write-Host "TAYYOR. Tunnel xizmat bo'lib o'rnatildi. Cloudflare'da manzil $local ga yo'naltirilgan bo'lsin." -ForegroundColor Green
    exit 0
}

$log = Join-Path $dir 'tunnel.log'
Remove-Item $log -ErrorAction SilentlyContinue
$process = Start-Process $exe -ArgumentList "tunnel --no-autoupdate --url $local --logfile `"$log`"" -NoNewWindow -PassThru
try {
    $url = $null
    for ($i = 0; $i -lt 60 -and -not $url -and -not $process.HasExited; $i++) {
        Start-Sleep -Seconds 1
        if (Test-Path $log) {
            $found = Select-String -Path $log -Pattern 'https://(?!api\.)[a-z0-9-]+\.trycloudflare\.com' | Select-Object -First 1
            if ($found) { $url = $found.Matches[0].Value }
        }
    }
    if (-not $url) { throw "Cloudflare manzil bermadi. Internetni tekshirib, qayta urining. Batafsil: $log" }
    Write-Host ""
    Write-Host "TAYYOR. Internetdagi manzil (1 daqiqagacha kuting):" -ForegroundColor Green
    Write-Host "  $url" -ForegroundColor Green
    Write-Host "Bu manzilni faqat xodimlarga bering. Shu oyna yopilsa, manzil ishlamay qoladi; keyingi safar yangisi beriladi."
    Set-Clipboard -Value $url -ErrorAction SilentlyContinue
    $process.WaitForExit()
    Write-Warning "Tunnel uzildi, manzil endi ishlamaydi. Qayta ishga tushiring. Batafsil: $log"
} finally {
    if (-not $process.HasExited) { $process.Kill() }
}
