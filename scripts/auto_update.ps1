# Automatic Safe GitHub Code Sync & Production Rebuild Helper
# Runs automatically when START_24x7_ML_SERVER.bat is launched.
param(
    [switch]$ForceUpdate
)

$ErrorActionPreference = "Continue"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$DataDir = Join-Path $Root "ml_customs\data"
$ShaFile = Join-Path $DataDir "github_main_sha.txt"
$BuildIdFile = Join-Path $Root ".next\BUILD_ID"

# Ensure all 6 ML folders exist automatically
foreach ($d in @("cost sheets", "data for lerning", "china documents", "predicted invoices", "other learning", "temp plans", "ml_customs\data")) {
    $full = Join-Path $Root $d
    if (-not (Test-Path $full)) {
        New-Item -ItemType Directory -Path $full -Force | Out-Null
    }
}

$updatedCode = $false

# Path A: Standard Git pull if Git is installed and working tree is clean
$gitCmd = Get-Command git -ErrorAction SilentlyContinue
if ($gitCmd -and (Test-Path (Join-Path $Root ".git"))) {
    try {
        $dirty = (git status --porcelain 2>$null)
        if (-not $dirty) {
            git fetch origin main 2>$null
            $localH = (git rev-parse HEAD 2>$null).Trim()
            $remoteH = (git rev-parse origin/main 2>$null).Trim()
            if ($localH -and $remoteH -and $localH -ne $remoteH) {
                Write-Host "[AUTO-UPDATE] Pulling latest code from GitHub ($($localH.Substring(0,7)) -> $($remoteH.Substring(0,7)))..." -ForegroundColor Cyan
                Stop-Process -Name node,python -Force -ErrorAction SilentlyContinue
                git pull --ff-only origin main
                if ($LASTEXITCODE -eq 0) {
                    $updatedCode = $true
                    $remoteH | Set-Content $ShaFile -Encoding UTF8
                }
            }
        } else {
            Write-Host "[INFO] Local dev changes detected in git; skipping overwrite pull." -ForegroundColor Yellow
        }
    } catch {
        Write-Host "[INFO] Git sync skipped ($($_.Exception.Message))" -ForegroundColor Yellow
    }
} else {
    # Path B: Zero-Git HTTPS Zip Sync (for deployment PCs like USI where Git is not installed)
    try {
        $resp = Invoke-RestMethod -Uri "https://api.github.com/repos/i4uzats011-max/eta-usi/commits/main" -Headers @{ "User-Agent" = "USI-Bat-Updater" } -TimeoutSec 8
        $remoteSha = [string]$resp.sha
        $prevSha = if (Test-Path $ShaFile) { (Get-Content $ShaFile -Raw).Trim() } else { "" }

        if ($ForceUpdate -or ($remoteSha -and $remoteSha -ne $prevSha)) {
            Write-Host "[AUTO-UPDATE] Downloading latest GitHub update ($($remoteSha.Substring(0,7)))..." -ForegroundColor Cyan
            Stop-Process -Name node,python -Force -ErrorAction SilentlyContinue
            Start-Sleep -Milliseconds 700

            $zipPath = Join-Path $env:TEMP "eta_usi_update.zip"
            $extractRoot = Join-Path $env:TEMP "eta_usi_extract"
            Remove-Item $zipPath, $extractRoot -Recurse -Force -ErrorAction SilentlyContinue

            Invoke-WebRequest -Uri "https://github.com/i4uzats011-max/eta-usi/archive/refs/heads/main.zip" -OutFile $zipPath -TimeoutSec 60
            Expand-Archive -Path $zipPath -DestinationPath $extractRoot -Force
            $srcDir = Join-Path $extractRoot "eta-usi-main"
            if (Test-Path $srcDir) {
                robocopy $srcDir $Root /E /XD node_modules .next .git "ml_customs\data" "data for lerning" "cost sheets" "china documents" "predicted invoices" "other learning" "temp plans" /XF .env .env.local /NFL /NDL /NJH /NJS | Out-Null
                $updatedCode = $true
                $remoteSha | Set-Content $ShaFile -Encoding UTF8
                Write-Host "[OK] Latest code synced cleanly (data folders & .env.local preserved)." -ForegroundColor Green
            }
            Remove-Item $zipPath, $extractRoot -Recurse -Force -ErrorAction SilentlyContinue
        }
    } catch {
        Write-Host "[INFO] GitHub check offline/skipped: $($_.Exception.Message)" -ForegroundColor Yellow
    }
}

# Rebuild cleanly if new code arrived OR .next\BUILD_ID is missing
if ($updatedCode -or -not (Test-Path $BuildIdFile)) {
    Write-Host "[BUILD] Installing dependencies & building Next.js production bundle..." -ForegroundColor Cyan
    Stop-Process -Name node -Force -ErrorAction SilentlyContinue
    if (Test-Path (Join-Path $Root ".next")) {
        Remove-Item (Join-Path $Root ".next") -Recurse -Force -ErrorAction SilentlyContinue
    }
    if (-not (Test-Path (Join-Path $Root "node_modules")) -or $updatedCode) {
        & npm.cmd install --no-audit --no-fund
    }
    & npm.cmd run build
    if ($LASTEXITCODE -eq 0) {
        Write-Host "[OK] Next.js production build ready!" -ForegroundColor Green
    } else {
        Write-Host "[WARN] Build exited with code $LASTEXITCODE." -ForegroundColor Yellow
    }
} else {
    Write-Host "[OK] Code & .next build are already up-to-date." -ForegroundColor Green
}

if ($updatedCode) {
    # Signal batch wrapper to re-exec updated START_24x7_ML_SERVER.bat cleanly from line 1
    exit 42
}
exit 0
