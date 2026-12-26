@echo off
rem Dasturni Cloudflare orqali internetda ochadi. Oyna ochiq turguncha ishlaydi.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-online.ps1" %*
pause
