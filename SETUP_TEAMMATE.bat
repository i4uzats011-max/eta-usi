@echo off
setlocal enabledelayedexpansion
title CargoLogisticsPro - Teammate Auto Setup

echo ============================================================
echo   CargoLogisticsPro (eta-usi) - Teammate Auto Setup
echo ============================================================
echo.

set "REPO_URL=https://github.com/i4uzats011-max/eta-usi.git"
set "REPO_DIR=eta-usi"
set "START_DIR=%CD%"

:: ------------------------------------------------------------
:: 1. Check Prerequisites (Git & Node.js)
:: ------------------------------------------------------------
echo [1/6] Checking Git and Node.js...
where git >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Git is not installed!
    echo Download and install Git from: https://git-scm.com/download/win
    echo Then run this file again.
    pause
    exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js is not installed!
    echo Download and install Node.js LTS from: https://nodejs.org/
    echo Then run this file again.
    pause
    exit /b 1
)

for /f "tokens=*" %%i in ('git --version') do echo   Found: %%i
for /f "tokens=*" %%i in ('node -v') do echo   Found: Node %%i
echo.

:: ------------------------------------------------------------
:: 2. Configure Teammate GitHub Identity
:: ------------------------------------------------------------
echo [2/6] GitHub Identity Setup
set /p "GIT_NAME=Enter your Name (e.g. Rahul Clearance): "
set /p "GIT_EMAIL=Enter your GitHub Email: "

if not "%GIT_NAME%"=="" git config --global user.name "%GIT_NAME%"
if not "%GIT_EMAIL%"=="" git config --global user.email "%GIT_EMAIL%"
git config --global credential.helper manager >nul 2>nul
echo   Git identity configured for: %GIT_NAME% ^<%GIT_EMAIL%^>
echo.

:: ------------------------------------------------------------
:: 3. Select Role & Branch
:: ------------------------------------------------------------
echo [3/6] Select your Team Role:
echo   1. Clearance (Login Design + Clearance)  -^> feat/clearance-login
echo   2. Accounts (Accounts Module)            -^> feat/accounts
echo   3. Head / Main Developer                 -^> main
echo   4. Custom Branch Name
echo.
set /p "ROLE_CHOICE=Enter choice (1/2/3/4): "

set "TARGET_BRANCH=feat/clearance-login"
if "%ROLE_CHOICE%"=="1" set "TARGET_BRANCH=feat/clearance-login"
if "%ROLE_CHOICE%"=="2" set "TARGET_BRANCH=feat/accounts"
if "%ROLE_CHOICE%"=="3" set "TARGET_BRANCH=main"
if "%ROLE_CHOICE%"=="4" set /p "TARGET_BRANCH=Enter custom branch name: "

echo   Selected branch: %TARGET_BRANCH%
echo.

:: ------------------------------------------------------------
:: 4. Clone or Update Repository
:: ------------------------------------------------------------
echo [4/6] Setting up repository...
if exist ".git" (
    echo   Already inside git repository.
    set "PROJECT_PATH=%CD%"
) else (
    if exist "%REPO_DIR%\.git" (
        echo   Found existing folder '%REPO_DIR%'. Updating...
        cd /d "%REPO_DIR%"
        set "PROJECT_PATH=%CD%"
    ) else (
        echo   Cloning %REPO_URL% ...
        git clone "%REPO_URL%" "%REPO_DIR%"
        if errorlevel 1 (
            echo [ERROR] Git clone failed. Check internet connection or GitHub access.
            pause
            exit /b 1
        )
        cd /d "%REPO_DIR%"
        set "PROJECT_PATH=%CD%"
    )
)

git fetch --all --prune
git checkout main >nul 2>nul
git pull origin main

:: Switch to or create the role branch
git show-ref --verify --quiet "refs/heads/%TARGET_BRANCH%"
if errorlevel 1 (
    git show-ref --verify --quiet "refs/remotes/origin/%TARGET_BRANCH%"
    if errorlevel 1 (
        echo   Creating new local branch: %TARGET_BRANCH%
        git checkout -b "%TARGET_BRANCH%"
    ) else (
        echo   Checking out remote branch: %TARGET_BRANCH%
        git checkout -b "%TARGET_BRANCH%" "origin/%TARGET_BRANCH%"
    )
) else (
    echo   Switching to existing branch: %TARGET_BRANCH%
    git checkout "%TARGET_BRANCH%"
    git merge main --no-edit >nul 2>nul
)
echo.

:: ------------------------------------------------------------
:: 5. Environment File (.env) Setup
:: ------------------------------------------------------------
echo [5/6] Configuring environment (.env)...
if exist ".env" (
    echo   .env already exists. Keeping existing file.
) else (
    if exist "%START_DIR%\.env" (
        copy /y "%START_DIR%\.env" ".env" >nul
        echo   Copied .env from setup folder automatically!
    ) else if exist ".env.example" (
        copy /y ".env.example" ".env" >nul
        echo   [IMPORTANT] Created .env from .env.example.
        echo   Please ask Head for the real .env values and paste them into .env.
    ) else (
        echo   [WARNING] No .env or .env.example found.
    )
)
echo.

:: ------------------------------------------------------------
:: 6. Install Dependencies (Node + Optional Python ML)
:: ------------------------------------------------------------
echo [6/6] Installing Node.js dependencies (npm install)...
call npm install
if errorlevel 1 (
    echo [WARNING] npm install encountered an error. You can re-run 'npm install' manually.
)
echo.

set /p "INSTALL_PY=Do you also need Python ML dependencies? (y/N): "
if /i "%INSTALL_PY%"=="y" (
    where py >nul 2>nul
    if errorlevel 1 (
        echo   [WARNING] Python launcher 'py' not found. Skipping Python setup.
    ) else (
        if not exist ".venv" py -m venv .venv
        call .venv\Scripts\activate.bat
        if exist "requirements-ml.txt" pip install -r requirements-ml.txt
        deactivate >nul 2>nul
    )
)

:: ------------------------------------------------------------
:: GitHub Collaborator / Auth Reminder
:: ------------------------------------------------------------
echo.
echo ============================================================
echo   SETUP COMPLETE!
echo ============================================================
echo   Project Folder : %PROJECT_PATH%
echo   Active Branch  : %TARGET_BRANCH%
echo   Git User       : %GIT_NAME% ^<%GIT_EMAIL%^>
echo.
echo   IMPORTANT FOR GITHUB PUSH ACCESS (ID APPROVAL):
echo   1. Head must add your GitHub username in:
echo      https://github.com/i4uzats011-max/eta-usi/settings/access
echo   2. Check your email / GitHub notifications and ACCEPT the invite.
echo   3. On your first 'git push -u origin %TARGET_BRANCH%', sign in via the
echo      GitHub browser popup to authorize this PC.
echo.
echo   Next Step: Open '%PROJECT_PATH%' in Antigravity and run: npm run dev
echo ============================================================
echo.
pause
endlocal
