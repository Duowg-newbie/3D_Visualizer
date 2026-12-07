@echo off
cd /d "%~dp0"
set "PATH=C:\Program Files\nodejs;%PATH%"
echo Dang khoi dong Face 3D Benchmark (Next.js)...
echo Mo trinh duyet tai: http://localhost:3000
call "C:\Program Files\nodejs\npm.cmd" run dev
pause
