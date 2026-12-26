# Loyihani Google Drive papkasidan (manba) lokal diskka sinxronlab, serverni ishga tushiradi.
# Sabab: Google Drive sinxronizatsiyasi npm install paytida ko'p sonli kichik fayl yozishga xalaqit beradi.
# Foydalanish: G: diskdagi manba fayllarni tahrirlang, so'ng shu skriptni ishga tushiring.

# -SyncOnly: faqat fayllarni ko'chiradi, serverni ishga tushirmaydi (install-server.bat ishlatadi).

param([switch]$SyncOnly)

$ErrorActionPreference = 'Stop'

$src = Split-Path -Parent $PSScriptRoot
$dst = "C:\Users\user\accounting-app-run"
if (-not (Test-Path $dst)) { $dst = Join-Path $env:USERPROFILE 'accounting-app-run' }
$nodeDir = "C:\Program Files\nodejs"
$env:Path = "$nodeDir;$env:Path"

if (-not $SyncOnly -and (Get-ScheduledTask -TaskName 'AccountingServer' -ErrorAction SilentlyContinue)) {
    Write-Host "Server bu kompyuterda avtomatik ishlaydi, qo'lda ishga tushirish shart emas."
    Write-Host "Yangi versiyani o'rnatish uchun install-server.bat ni ishga tushiring."
    exit 0
}

Write-Host "Sinxronlanmoqda: $src -> $dst"
robocopy $src $dst /MIR /R:3 /W:2 /XD .git node_modules backups cert runtime yuklamalar /XF accounting.db accounting.db-journal .jwt-secret .env *.pkg-hash /NFL /NDL /NJH /NJS | Out-Null
# robocopy: 8 va undan katta kod - fayllar to'liq ko'chmagan
if ($LASTEXITCODE -ge 8) { throw "Fayllar ko'chirilmadi (robocopy kodi $LASTEXITCODE)" }
# Tayyor paket (scripts/build-package.sh): Node.js va kutubxonalar ichida keladi
if (Test-Path (Join-Path $src 'runtime')) {
    robocopy (Join-Path $src 'runtime') (Join-Path $dst 'runtime') /E /R:3 /W:2 /NFL /NDL /NJH /NJS | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Node.js fayllari ko'chirilmadi (robocopy kodi $LASTEXITCODE)" }
}
if ($SyncOnly) { exit 0 }

Set-Location $dst

$pkgHashFile = "$dst.pkg-hash"
$currentHash = (Get-FileHash (Join-Path $src "package.json")).Hash
$needsInstall = $true

if ((Test-Path $pkgHashFile) -and (Test-Path (Join-Path $dst "node_modules"))) {
    $prevHash = (Get-Content $pkgHashFile -Raw).Trim()
    if ($prevHash -eq $currentHash) {
        $needsInstall = $false
    }
}

if ($needsInstall) {
    Write-Host "package.json o'zgargan yoki node_modules yo'q -- npm install ishga tushirilmoqda..."
    npm install
    cmd /c "npm approve-scripts --allow-scripts-pending >nul 2>&1"
    Set-Content -Path $pkgHashFile -Value $currentHash
} else {
    Write-Host "Bog'liqliklar yangilangan holatda, npm install o'tkazib yuborildi."
}

Write-Host ""
Write-Host "Server ishga tushmoqda: http://localhost:5000"
Write-Host "To'xtatish uchun: Ctrl+C"
Write-Host ""

node server.js
