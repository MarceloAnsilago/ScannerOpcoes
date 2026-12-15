@echo off
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
set NIVEL=%1
if "%NIVEL%"=="" set NIVEL=100
python -m plataforma.sonda executar --nivel %NIVEL% --minutos 30 --aguardar
pause
