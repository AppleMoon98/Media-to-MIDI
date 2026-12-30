@echo off
chcp 65001 >nul
title Song to MIDI
cd /d "%~dp0"
set "PY=python"
if exist ".venv\Scripts\python.exe" set "PY=.venv\Scripts\python.exe"
"%PY%" -c "1" >nul 2>nul
if errorlevel 1 (
  echo 먼저 "처음 설치.bat"을 실행해 주세요.
  pause
  exit /b 1
)
"%PY%" tool\serve.py %*
if errorlevel 1 pause
