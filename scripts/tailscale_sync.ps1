# Automatic GitHub + Tailscale Remote Server Sync Runner
# Configure TAILSCALE_SERVER_HOST (e.g. 100.x.y.z or MagicDNS name) & TAILSCALE_REMOTE_PATH in .env.local
$ErrorActionPreference = "Continue"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

# Load .env.local variables
foreach ($envFile in @(".env.local", ".env")) {
    $fp = Join-Path $Root $envFile
    if (Test-Path $fp) {
        Get-Content $fp | ForEach-Object {
            if ($_ -match '^\s*([^#=]+?)\s*=\s*(.*)\s*$') {
                $k = $Matches[1].Trim()
                $v = $Matches[2].Trim().Trim('"').Trim("'")
                if (-not [Environment]::GetEnvironmentVariable($k)) {
                    [Environment]::SetEnvironmentVariable($k, $v, "Process")
                }
            }
        }
    }
}

Write-Host "[1/2] Pushing verified code to GitHub origin/main..." -ForegroundColor Cyan
git push origin main

$tsHost = [Environment]::GetEnvironmentVariable("TAILSCALE_SERVER_HOST")
$tsUser = [Environment]::GetEnvironmentVariable("TAILSCALE_SERVER_USER")
$tsPath = [Environment]::GetEnvironmentVariable("TAILSCALE_REMOTE_PATH")

if (-not $tsHost) {
    Write-Host "[INFO] TAILSCALE_SERVER_HOST not set yet in .env.local. Skipping direct Tailscale push (remote daemon will auto-pull from GitHub)." -ForegroundColor Yellow
    exit 0
}

Write-Host "[2/2] Syncing directly to Tailscale Server ($tsHost -> $tsPath)..." -ForegroundColor Green

# Try SSH pull first if TAILSCALE_SERVER_USER + path are configured
if ($tsUser -and $tsPath) {
    ssh -o ConnectTimeout=8 "$tsUser@$tsHost" "cd /d `"$tsPath`" && git pull --ff-only origin main" 2>$null
    if ($LASTEXITCODE -eq 0) {
        Write-Host "[OK] Remote Tailscale server synced via SSH git pull!" -ForegroundColor Green
        exit 0
    }
}

# Fallback: if TAILSCALE_REMOTE_PATH is a Windows UNC/SMB share over Tailscale (e.g. \\100.x.y.z\anti)
if ($tsPath -and $tsPath.StartsWith("\\")) {
    robocopy $Root $tsPath /MIR /XD node_modules .next .git ml_customs\data\product_images ml_customs\data\whatsapp_session "data for lerning" /NFL /NDL /NJH /NJS
    Write-Host "[OK] Remote Tailscale UNC folder synced via robocopy!" -ForegroundColor Green
} else {
    Write-Host "[NOTE] Remote 24x7 daemon automatically polls GitHub & pulls every cycle." -ForegroundColor Cyan
}
