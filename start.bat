@echo off
REM Start NeuroRead on http://localhost:8000 (opens your browser). Close this window or press Ctrl+C to stop.
cd /d "%~dp0"
if not exist .venv\Scripts\python.exe (
  echo NeuroRead is not set up yet. Run setup.ps1 first.
  pause
  exit /b 1
)
.venv\Scripts\python.exe scripts\serve.py %*
