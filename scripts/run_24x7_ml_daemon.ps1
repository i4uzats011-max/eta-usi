# 24/7 Self-Restarting Windows Service Runner for USI Autonomous ML Daemon
$ErrorActionPreference = "Continue"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

Write-Host "Starting USI 24/7 Autonomous ML Learning & Sync Daemon in $Root ..." -ForegroundColor Cyan

while ($true) {
    try {
        py -m ml_customs.daemon_24x7
    } catch {
        Write-Host "Daemon exited with error: $_" -ForegroundColor Red
    }
    Write-Host "Restarting daemon in 10 seconds..." -ForegroundColor Yellow
    Start-Sleep -Seconds 10
}
