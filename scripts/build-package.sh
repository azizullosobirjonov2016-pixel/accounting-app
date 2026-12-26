#!/usr/bin/env bash
# Windows uchun tayyor papka (ZIP): dastur + Node.js + kutubxonalar + cloudflared. Foydalanish: scripts/build-package.sh <chiqish papkasi>
# Korxona fayllari (yuklamalar/), baza va sirlar paketga kirmaydi.
set -euo pipefail
NODE_VERSION=${NODE_VERSION:-$(curl -fsS https://nodejs.org/dist/index.json | node -pe 'JSON.parse(require("fs").readFileSync(0)).find(r => r.version.startsWith("v24.")).version')}
repo=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$1"; out=$(cd "$1" && pwd)
work=$(mktemp -d "$out/build.XXXXXX"); root="$work/Buxgalteriya"; app="$root/dastur"; runtime="$app/runtime"
node_dir="$runtime/node-$NODE_VERSION"
libs="$runtime/libs-$(sha256sum "$repo/package.json" | cut -c1-12 | tr a-f A-F)"
mkdir -p "$node_dir" "$libs" "$work/npm"

(cd "$repo" && cp -r --parents server.js index.html package.json .env.example SERVER_README.md css js \
    scripts/install-server.ps1 scripts/run-local.ps1 scripts/start-online.ps1 scripts/make-cert.js scripts/seed-currencies.js \
    install-server.bat start-online.bat "$app")

fetch_node() {
    curl -fsSo "$node_dir/node.exe" "https://nodejs.org/dist/$NODE_VERSION/win-x64/node.exe"
    curl -fsS "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt" | grep ' win-x64/node.exe$' | cut -d' ' -f1 | sed "s|\$|  $node_dir/node.exe|" | sha256sum -c --quiet
}
fetch_libs() {
    cp "$repo/package.json" "$work/npm/"
    cd "$work/npm"
    npm install --omit=dev --no-audit --no-fund --ignore-scripts --silent
    (cd node_modules/sqlite3 && node ../prebuild-install/bin.js -r napi --platform win32 --arch x64 && rm -rf deps src)
    test "$(head -c 2 node_modules/sqlite3/build/Release/node_sqlite3.node)" = MZ
    rm -rf node_modules/.bin
    cp -r node_modules/. "$libs/"
}
fetch_node & a=$!
fetch_libs & b=$!
curl -fsSLo "$runtime/cloudflared.exe" https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe & c=$!
wait $a; wait $b; wait $c
# Bir xil versiya har paketda bir xil sanali: robocopy ishlab turgan node.exe ni qayta yozishga urinmaydi
touch -d '2026-01-01 00:00:00 UTC' "$node_dir/node.exe"

bat() { printf '%s\r\n' '@echo off' "if not exist \"%~dp0dastur\\$2\" (echo Avval ZIP faylni oching: ong tugma, Extract all / Izvlech vse. & pause & exit /b 1)" "call \"%~dp0dastur\\$2\" %*" > "$root/$1"; }
bat 1-ORNATISH.bat install-server.bat
bat 2-INTERNETGA-OCHISH.bat start-online.bat
sed 's/$/\r/' > "$root/OQING.txt" <<'T'
BUXGALTERIYA VA OMBOR DASTURI

Hammasi shu papkada, alohida hech narsa yuklash shart emas (64 bitli Windows 10/11).

1) 1-ORNATISH.bat ni ikki marta bosing, "Da / Yes" deng, TAYYOR yozuvini kuting.
   Avvalgi baza va zaxiralar saqlanib qoladi. Yangilash ham shu fayl bilan.
2) Brauzerda https://localhost:5000 ni oching. Birinchi marta bo'lsa, rahbar hisobini oching.
3) Internetdan kirish kerak bo'lsa: 2-INTERNETGA-OCHISH.bat.
   Chiqqan manzil oyna ochiq turguncha ishlaydi, har safar yangi bo'ladi.
4) Boshlangich_malumot.xlsx ni to'ldiring va dasturda yuklang:
   Sozlamalar - Boshlang'ich ma'lumot (Excel).

Kok ogohlantirish chiqsa: "Podrobnee / More info", keyin "Vypolnit / Run anyway".
O'rnatilgach, bu papka shart emas: dastur accounting-app-run papkasida ishlaydi.
T
(cd "$repo" && node -e "global.XLSX=require('./js/vendor/xlsx.full.min.js');const {setupImport}=require('./js/setup-import');require('fs').writeFileSync(process.argv[1],XLSX.write(setupImport.template(),{type:'buffer',bookType:'xlsx'}))" "$root/Boshlangich_malumot.xlsx")
rm -f "$out/Buxgalteriya.zip"
(cd "$work" && zip -qr "$out/Buxgalteriya.zip" Buxgalteriya)
rm -rf "$work"
ls -la "$out/Buxgalteriya.zip"
