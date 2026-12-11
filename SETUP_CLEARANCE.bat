@echo off
setlocal
title CargoLogisticsPro - Clearance ^& Login Setup

echo ============================================================
echo   CargoLogisticsPro - Clearance ^& Login Teammate Setup
echo   Assigned Branch: feat/clearance-login
echo ============================================================
echo.

set "REPO_URL=https://github.com/i4uzats011-max/eta-usi.git"
set "REPO_DIR=eta-usi"
set "TARGET_BRANCH=feat/clearance-login"
set "START_DIR=%CD%"

:: 1. Check Git and Node.js (auto-detect common install folders if not in PATH)
echo [1/5] Checking Git and Node.js...
where git >nul 2>nul
if errorlevel 1 (
    if exist "%ProgramFiles%\Git\cmd\git.exe" (
        set "PATH=%PATH%;%ProgramFiles%\Git\cmd"
    ) else if exist "%ProgramFiles%\Git\bin\git.exe" (
        set "PATH=%PATH%;%ProgramFiles%\Git\bin"
    ) else if exist "%ProgramFiles(x86)%\Git\cmd\git.exe" (
        set "PATH=%PATH%;%ProgramFiles(x86)%\Git\cmd"
    ) else if exist "%LOCALAPPDATA%\Programs\Git\cmd\git.exe" (
        set "PATH=%PATH%;%LOCALAPPDATA%\Programs\Git\cmd"
    )
)
where git >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Git is not installed or not found in PATH!
    echo Download: https://git-scm.com/download/win
    echo If already installed, restart your PC or reinstall with "Git from the command line" enabled.
    pause
    exit /b 1
)
where node >nul 2>nul
if errorlevel 1 (
    if exist "%ProgramFiles%\nodejs\node.exe" (
        set "PATH=%PATH%;%ProgramFiles%\nodejs"
    ) else if exist "%ProgramFiles(x86)%\nodejs\node.exe" (
        set "PATH=%PATH%;%ProgramFiles(x86)%\nodejs"
    ) else if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" (
        set "PATH=%PATH%;%LOCALAPPDATA%\Programs\nodejs"
    )
)
where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js is not installed or not found in PATH!
    echo Download: https://nodejs.org/
    pause
    exit /b 1
)
echo   Git and Node.js OK.
echo.

:: 2. Configure Git Identity (Verified GitHub Account)
echo [2/5] Configuring GitHub Identity for pratibhashah4181-web...
set "GIT_USER=pratibhashah4181-web"
set "GIT_NAME=Pratibha Shah"
set "GIT_EMAIL=367715156+pratibhashah4181-web@users.noreply.github.com"

git config --global user.name "%GIT_NAME%"
git config --global user.email "%GIT_EMAIL%"
git config --global credential.helper manager >nul 2>nul
echo   GitHub User : %GIT_USER%
echo   Git Name    : %GIT_NAME%
echo   Git Email   : %GIT_EMAIL%
echo.

:: 3. Clone and lock onto feat/clearance-login
echo [3/5] Setting up repository on branch '%TARGET_BRANCH%'...
if exist ".git" (
    set "PROJECT_PATH=%CD%"
) else if exist "%REPO_DIR%\.git" (
    cd /d "%REPO_DIR%"
    set "PROJECT_PATH=%CD%"
) else (
    git clone -b "%TARGET_BRANCH%" "%REPO_URL%" "%REPO_DIR%"
    if errorlevel 1 (
        echo   Branch clone fallback: cloning main and switching...
        git clone "%REPO_URL%" "%REPO_DIR%"
        if errorlevel 1 (
            echo [ERROR] Clone failed. Check internet or GitHub invite.
            pause
            exit /b 1
        )
    )
    cd /d "%REPO_DIR%"
    set "PROJECT_PATH=%CD%"
)

git fetch --all --prune
git show-ref --verify --quiet "refs/heads/%TARGET_BRANCH%"
if errorlevel 1 (
    git show-ref --verify --quiet "refs/remotes/origin/%TARGET_BRANCH%"
    if errorlevel 1 (
        git checkout -b "%TARGET_BRANCH%"
    ) else (
        git checkout -b "%TARGET_BRANCH%" "origin/%TARGET_BRANCH%"
    )
) else (
    git checkout "%TARGET_BRANCH%"
    git pull origin "%TARGET_BRANCH%" >nul 2>nul
)
echo.

:: 4. Environment (.env) Setup
echo [4/5] Configuring .env...
if exist ".env" (
    echo   .env already exists.
) else if exist "%START_DIR%\.env" (
    copy /y "%START_DIR%\.env" ".env" >nul
    echo   Copied .env automatically!
) else if exist ".env.example" (
    copy /y ".env.example" ".env" >nul
    echo   [NOTE] Created .env from .env.example. Paste the values given by Head.
)
echo.

:: 5. Install Node dependencies
echo [5/5] Installing dependencies (npm install)...
call npm install
echo.

echo ============================================================
echo   CLEARANCE SETUP COMPLETE!
echo ============================================================
echo   Folder : %PROJECT_PATH%
echo   Branch : %TARGET_BRANCH% (Sirf isi branch par kaam karein)
echo.
echo   Scope  : Login Design, Clearance, Loading, Packing List ^& Invoice ONLY
echo   Rules  :
echo     - Kabhi bhi 'main' branch par push na karein.
echo     - Kaam save karne ke liye:
echo         git add .
echo         git commit -m "Clearance/Login update"
echo         git push -u origin %TARGET_BRANCH%
echo     - Phir GitHub par Pull Request banayein (Head review karega).
echo.
echo   Start dev server: npm run dev
echo ============================================================
echo.
pause
endlocal
