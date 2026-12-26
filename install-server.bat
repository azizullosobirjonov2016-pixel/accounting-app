@echo off
rem Dasturni shu kompyuterda doimiy server qilib o'rnatadi yoki yangilaydi. O'chirish: install-server.bat -Remove
rem Fayllar avval oddiy huquqda ko'chiriladi: administrator oynasi Google Drive diskini ko'rmasligi mumkin.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\run-local.ps1" -SyncOnly
if errorlevel 1 goto failed
set "APP=C:\Users\user\accounting-app-run"
if not exist "%APP%" set "APP=%USERPROFILE%\accounting-app-run"
powershell -NoProfile -Command "Start-Process powershell -Verb RunAs -ArgumentList '-NoExit -NoProfile -ExecutionPolicy Bypass -File \"%APP%\scripts\install-server.ps1\" -RunAsUser \"%USERDOMAIN%\%USERNAME%\" %*'"
if errorlevel 1 goto failed
echo O'rnatish yangi oynada davom etmoqda.
pause
exit /b 0
:failed
echo O'rnatilmadi. Yuqoridagi xabarni o'qing.
pause
exit /b 1
