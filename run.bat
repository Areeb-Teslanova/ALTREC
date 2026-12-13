@echo off
REM ALTREC one-command launcher (Windows)
REM Usage:  run.bat          -> dev mode (UI :5173 + API :8000)
REM         run.bat --prod   -> single port :8000
python "%~dp0run.py" %*
