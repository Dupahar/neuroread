# One-time setup on Windows: Python venv (+CUDA PyTorch if an NVIDIA GPU is present), backend deps, frontend build.
# Usage (PowerShell, from this folder):  ./setup.ps1
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
if (-not (Test-Path .venv)) { python -m venv .venv }
$py = ".\.venv\Scripts\python.exe"
& $py -m pip install --upgrade pip
$gpu = Get-CimInstance Win32_VideoController | Where-Object { $_.Name -like "*NVIDIA*" }
if ($gpu) { & $py -m pip install torch --index-url https://download.pytorch.org/whl/cu128 }
else      { & $py -m pip install torch --index-url https://download.pytorch.org/whl/cpu }
& $py -m pip install -r backend\requirements-dev.txt
npm --prefix frontend ci
npm --prefix frontend run build
Write-Host "`nSetup complete. Start NeuroRead with:  .\start.bat" -ForegroundColor Green
