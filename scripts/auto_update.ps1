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
$MiddlewareManifest = Join-Path $Root ".next\server\middleware-manifest.json"

# Ensure all 6 ML folders exist automatically
foreach ($d in @("cost sheets", "data for lerning", "china documents", "predicted invoices", "other learning", "temp plans", "ml_customs\data")) {
    $full = Join-Path $Root $d
    if (-not (Test-Path $full)) {
        New-Item -ItemType Directory -Path $full -Force | Out-Null
    }
}

$updatedCode = $false
$pendingSha = ""

$prevBuiltSha = if (Test-Path $ShaFile) { (Get-Content $ShaFile -Raw).Trim() } else { "" }

# Path A: Safe Git pull (auto-cleans/stashes runtime JSON & build caches so pulling never blocks)
$gitCmd = Get-Command git -ErrorAction SilentlyContinue
if ($gitCmd -and (Test-Path (Join-Path $Root ".git"))) {
    try {
        # Discard purely runtime-generated artifacts so Git pull never conflicts
        git checkout -- ml_customs/data/*.json tsconfig.tsbuildinfo 2>$null
        $dirty = (git status --porcelain 2>$null)
        $didStash = $false
        if ($dirty) {
            Write-Host "[AUTO-UPDATE] Stashing local workspace edits safely before pull..." -ForegroundColor Yellow
            git stash push -u -m "auto_update_stash" 2>$null | Out-Null
            if ($LASTEXITCODE -eq 0) { $didStash = $true }
        }
        git fetch origin main 2>$null
        $localH = (git rev-parse HEAD 2>$null).Trim()
        $remoteH = (git rev-parse origin/main 2>$null).Trim()
        if ($localH -and $remoteH -and $localH -ne $remoteH) {
            Write-Host "[AUTO-UPDATE] Pulling latest code from GitHub ($($localH.Substring(0,7)) -> $($remoteH.Substring(0,7)))..." -ForegroundColor Cyan
            Stop-Process -Name node,python -Force -ErrorAction SilentlyContinue
            git pull --rebase --autostash origin main
            if ($LASTEXITCODE -eq 0) {
                $updatedCode = $true
                $pendingSha = $remoteH
            } else {
                git rebase --abort 2>$null | Out-Null
                git reset --hard origin/main
                if ($LASTEXITCODE -eq 0) {
                    $updatedCode = $true
                    $pendingSha = $remoteH
                }
            }
        } elseif ($remoteH) {
            $pendingSha = $remoteH
            if ($prevBuiltSha -and $prevBuiltSha -ne $remoteH) {
                Write-Host "[AUTO-UPDATE] Detected newly pulled commit ($($prevBuiltSha.Substring(0,7)) -> $($remoteH.Substring(0,7))) — rebuild scheduled." -ForegroundColor Cyan
                $updatedCode = $true
            }
        }
        if ($didStash) {
            git stash pop 2>$null | Out-Null
        }
    } catch {
        Write-Host "[INFO] Git sync note ($($_.Exception.Message))" -ForegroundColor Yellow
    }
} else {
    # Path B: Zero-Git HTTPS Zip Sync (for deployment PCs like USI where Git is not installed)
    try {
        $resp = Invoke-RestMethod -Uri "https://api.github.com/repos/i4uzats011-max/eta-usi/commits/main" -Headers @{ "User-Agent" = "USI-Bat-Updater" } -TimeoutSec 8
        $remoteSha = [string]$resp.sha

        if ($ForceUpdate -or ($remoteSha -and $remoteSha -ne $prevBuiltSha)) {
            Write-Host "[AUTO-UPDATE] Downloading latest GitHub update ($($remoteSha.Substring(0,7)))..." -ForegroundColor Cyan
            Stop-Process -Name node,python -Force -ErrorAction SilentlyContinue
            Start-Sleep -Milliseconds 900

            $zipPath = Join-Path $env:TEMP "eta_usi_update.zip"
            $extractRoot = Join-Path $env:TEMP "eta_usi_extract"
            Remove-Item $zipPath, $extractRoot -Recurse -Force -ErrorAction SilentlyContinue

            Invoke-WebRequest -Uri "https://github.com/i4uzats011-max/eta-usi/archive/refs/heads/main.zip" -OutFile $zipPath -TimeoutSec 60
            Expand-Archive -Path $zipPath -DestinationPath $extractRoot -Force
            $srcDir = Join-Path $extractRoot "eta-usi-main"
            if (Test-Path $srcDir) {
                robocopy $srcDir $Root /E /XD node_modules .next .git "ml_customs\data\whatsapp_session" "data for lerning" "cost sheets" "china documents" "predicted invoices" "other learning" "temp plans" /XF .env .env.local customs_knowledge.db github_main_sha.txt daemon_stop_requested.flag whatsapp_bot.pid whatsapp_bot_state.json whatsapp_bot_config.json whatsapp_qr_status.json whatsapp_qr.png whatsapp_bot.log /NFL /NDL /NJH /NJS | Out-Null
                $updatedCode = $true
                $pendingSha = $remoteSha
                Write-Host "[OK] Latest code synced cleanly (data folders & .env.local preserved)." -ForegroundColor Green
            }
            Remove-Item $zipPath, $extractRoot -Recurse -Force -ErrorAction SilentlyContinue
        }
    } catch {
        Write-Host "[INFO] GitHub check offline/skipped: $($_.Exception.Message)" -ForegroundColor Yellow
    }
}

$buildValid = (Test-Path $BuildIdFile) -and (Test-Path $MiddlewareManifest)

# Rebuild cleanly if new code arrived OR existing .next build is missing/incomplete
if ($updatedCode -or -not $buildValid) {
    Write-Host "[BUILD] Installing dependencies & building complete Next.js bundle..." -ForegroundColor Cyan
    Stop-Process -Name node -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 600
    if (Test-Path (Join-Path $Root ".next")) {
        Remove-Item (Join-Path $Root ".next") -Recurse -Force -ErrorAction SilentlyContinue
    }
    if (-not (Test-Path (Join-Path $Root "node_modules")) -or $updatedCode) {
        & npm.cmd install --no-audit --no-fund
    }
    & npm.cmd run build
    if ($LASTEXITCODE -eq 0 -and (Test-Path $BuildIdFile) -and (Test-Path $MiddlewareManifest)) {
        if ($pendingSha) {
            $pendingSha | Set-Content $ShaFile -Encoding UTF8
        }
        Write-Host "[OK] Complete Next.js production build ready!" -ForegroundColor Green
    } else {
        Write-Host "[WARN] Build incomplete; removing partial .next so local server falls back safely to dev mode." -ForegroundColor Yellow
        if (Test-Path (Join-Path $Root ".next")) {
            Remove-Item (Join-Path $Root ".next") -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
} else {
    Write-Host "[OK] Code & .next build are already complete and up-to-date." -ForegroundColor Green
}

if ($updatedCode) {
    exit 42
}
exit 0
