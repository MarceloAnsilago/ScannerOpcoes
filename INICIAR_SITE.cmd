@echo off
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
echo Envia as cotacoes do MT5 para o site. Deixe o MT5 aberto. Feche esta janela para parar.
python -m plataforma.publicar --fonte mt5
pause
