@echo off
title USI 24x7 Autonomous ML Learning ^& Sync Server
cd /d "%~dp0"
set "REPO_ROOT_DIR=%CD%"
color 0B

echo ============================================================================
echo   US INTERNATIONAL LOGISTICS - 24/7 LOCAL AUTONOMOUS ML SERVER
echo   1-Click Auto-Update from GitHub + Auto-Build + 24/7 ML + Employee WhatsApp
echo   REPO_ROOT_DIR = %REPO_ROOT_DIR%
echo ============================================================================
echo.

REM 0. Automatic 1-Click GitHub Pull & Production Rebuild (unless --skip-update or ML_SKIP_BAT_UPDATE=1)
if /i "%~1"=="--skip-update" goto SKIP_AUTO_UPDATE
if "%ML_SKIP_BAT_UPDATE%"=="1" goto SKIP_AUTO_UPDATE

where git >nul 2>nul && (
  if exist ".git" (
    echo [GIT] Cleaning runtime cache locks and syncing latest updates from GitHub...
    git checkout -- ml_customs/data/*.json tsconfig.tsbuildinfo >nul 2>nul
    git fetch origin main >nul 2>nul
    git pull --rebase --autostash origin main
    if errorlevel 1 (
      echo [GIT] Rebase had a local conflict; cleanly resetting runtime branch to origin/main...
      git rebase --abort >nul 2>nul
      git reset --hard origin/main
    )
  )
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\auto_update.ps1"
if "%ERRORLEVEL%"=="42" (
  echo [INFO] Updated batch/code loaded - launching refreshed START_24x7_ML_SERVER.bat...
  call "%~f0" --skip-update
  exit /b %ERRORLEVEL%
)
:SKIP_AUTO_UPDATE

REM 1. Ensure .env.local or .env exists & create built-in ML learning folders automatically
for %%D in ("cost sheets" "data for lerning" "china documents" "predicted invoices" "other learning" "temp plans") do (
  if not exist "%%~D" mkdir "%%~D" >nul 2>nul
)
if not exist ".env.local" (
  if not exist ".env" (
    if exist ".env.example" (
      copy ".env.example" ".env.local" >nul
      echo [SETUP] Created .env.local from .env.example.
      echo         Set MONGO_URI + your 4 learning paths in .env.local:
      echo           1. ML_OTHER_LEARNING_PATH
      echo           2. ML_CHINA_DOCUMENTS_PATH
      echo           3. ML_PREDICTED_INVOICE_PATH
      echo           4. ML_COST_SHEETS_PATH ^(Actual Container Cost Sheets Excel^)
    )
  )
)

REM 2. Find or Auto-Install Python 3.12+
set "PY_CMD="
where py >nul 2>nul && set "PY_CMD=py"
if "%PY_CMD%"=="" where python >nul 2>nul && set "PY_CMD=python"
if "%PY_CMD%"=="" if exist "%LOCALAPPDATA%\Programs\Python\Python314\python.exe" set "PY_CMD=%LOCALAPPDATA%\Programs\Python\Python314\python.exe"
if "%PY_CMD%"=="" if exist "%LOCALAPPDATA%\Programs\Python\Python312\python.exe" set "PY_CMD=%LOCALAPPDATA%\Programs\Python\Python312\python.exe"

if "%PY_CMD%"=="" (
  echo [SETUP] Python 3 not found - installing Python 3.12 automatically via winget...
  winget install --id Python.Python.3.12 -e --silent --accept-package-agreements --accept-source-agreements
  set "PATH=%LOCALAPPDATA%\Programs\Python\Python312;%LOCALAPPDATA%\Programs\Python\Python312\Scripts;%PATH%"
  if exist "%LOCALAPPDATA%\Programs\Python\Python312\python.exe" (
    set "PY_CMD=%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
  ) else (
    where python >nul 2>nul && set "PY_CMD=python"
  )
)

if "%PY_CMD%"=="" (
  echo [ERROR] Automatic Python install failed. Please install Python 3.10+ from python.org and re-run.
  pause
  exit /b 1
)
echo [OK] Python runtime: %PY_CMD%

REM 3. Ensure required Python ML libraries + Playwright WhatsApp Chromium runtime are installed
%PY_CMD% -c "import pypdf, openpyxl, sklearn, numpy, scipy, joblib, pymongo, pandas, playwright" >nul 2>nul
if errorlevel 1 (
  echo [SETUP] Installing required Python ML ^& WhatsApp Browser libraries...
  %PY_CMD% -m pip install --upgrade pip --quiet
  %PY_CMD% -m pip install --quiet pypdf openpyxl scikit-learn numpy scipy joblib pymongo pandas xlrd playwright
  %PY_CMD% -m playwright install chromium
)
echo [OK] Python ML libraries ^& Chromium WhatsApp runtime verified.

REM 4. Find or Auto-Install Node.js LTS
where node >nul 2>nul
if errorlevel 1 (
  echo [SETUP] Node.js not found - installing Node.js LTS automatically via winget...
  winget install --id OpenJS.NodeJS.LTS -e --silent --accept-package-agreements --accept-source-agreements
  set "PATH=%ProgramFiles%\nodejs;%PATH%"
)

where npm >nul 2>nul && (
  if not exist "node_modules" (
    echo [SETUP] Installing Node.js dependencies for local Meta-Orchestrator Hub...
    call npm.cmd install --no-audit --no-fund
  )
  set "LOCAL_APP_URL=http://127.0.0.1:3099"
  set "HAS_VALID_BUILD=0"
  if exist ".next\BUILD_ID" if exist ".next\server\middleware-manifest.json" set "HAS_VALID_BUILD=1"
  if "%HAS_VALID_BUILD%"=="1" (
    echo [OK] Starting Local Next.js ML Hub Server on http://127.0.0.1:3099 ...
    start "USI_Local_ML_Hub" /min cmd /c "node scripts\start-safe.js -p 3099"
  ) else (
    echo [OK] Starting Local Next.js ML Hub Dev-Runner on http://127.0.0.1:3099 ...
    start "USI_Local_ML_Hub" /min cmd /c "node scripts\dev-safe.js -p 3099"
  )
  timeout /t 4 /nobreak >nul
)

REM 4b. WhatsApp QR Bot stays STRICTLY locked until an Employee logs into http://127.0.0.1:3099/whatsapp
echo [OK] WhatsApp QR ^& ML Portal runs strictly after Employee Login at http://127.0.0.1:3099/whatsapp

REM 5. Infinite Self-Healing 24/7 Local Learning Loop
:DAEMON_LOOP
echo.
echo [%DATE% %TIME%] Running 24/7 Local Learning Watcher (CTRL+C to stop)...
%PY_CMD% -m ml_customs.daemon_24x7
echo [%DATE% %TIME%] Worker exited unexpectedly - restarting in 10 seconds...
timeout /t 10 /nobreak >nul
goto DAEMON_LOOP
