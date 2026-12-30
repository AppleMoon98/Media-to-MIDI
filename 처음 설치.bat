@echo off
chcp 65001 >nul
title Setup - Song to MIDI
cd /d "%~dp0"
if exist ".venv\Scripts\python.exe" goto ready
set "PY="
for %%V in (3.12 3.11 3.13 3.10) do if not defined PY py -%%V -c "import venv" >nul 2>nul && set "PY=py -%%V"
if not defined PY python -c "import sys, venv; sys.exit(not (3, 10) <= sys.version_info[:2] <= (3, 13))" >nul 2>nul && set "PY=python"
if not defined PY goto nopython
echo 파이썬을 준비합니다...
%PY% -m venv .venv
if errorlevel 1 goto novenv
:ready
".venv\Scripts\python.exe" tool\setup.py %*
echo.
pause
exit /b
:nopython
echo.
echo 파이썬 3.10 ~ 3.13이 없습니다. 명령 프롬프트에서 아래 명령으로 설치한 뒤 이 파일을 다시 실행해 주세요.
echo.
echo     winget install Python.Python.3.12
echo.
pause
exit /b 1
:novenv
echo.
echo 파이썬 환경을 만들지 못했습니다. 폴더에 쓸 수 있는지, 디스크에 자리가 있는지 확인해 주세요.
echo.
pause
exit /b 1
