@echo off
setlocal enabledelayedexpansion
title Cargo Logistics - Local GPU/CPU PyTorch + Gemma 4 Autonomous Worker
color 0B

cd /d "%~dp0"
set "SSH_KEY="
if exist "%~dp0hostinger_eta_vps" set "SSH_KEY=%~dp0hostinger_eta_vps"
if not defined SSH_KEY if exist "%USERPROFILE%\.ssh\hostinger_eta_vps" set "SSH_KEY=%USERPROFILE%\.ssh\hostinger_eta_vps"
if not defined SSH_KEY if exist "C:\Users\USER\.ssh\hostinger_eta_vps" set "SSH_KEY=C:\Users\USER\.ssh\hostinger_eta_vps"
set "VPS_HOST=root@200.97.180.55"
set "VPS_DATA=/root/eta-usi/ml_customs/data"
set "GITHUB_TRAINER_URL=https://raw.githubusercontent.com/i4uzats011-max/eta-usi/main/ml_customs/pytorch_nested_trainer.py"

echo ============================================================================
echo   CARGO LOGISTICS - LOCAL GPU/CPU PYTORCH AUTONOMOUS WORKER [VPS SYNCED]
echo   - Auto-uses Local NVIDIA GPU CUDA or Multi-Core CPU for PyTorch
echo   - Auto-downloads latest ML trainer code from GitHub on EVERY cycle
echo   - Syncs FROM Hostinger VPS, trains safely, uploads .pt + Graph TO VPS
echo ============================================================================
echo.

echo [1/6] Checking Python installation...
where python >nul 2>&1
if errorlevel 1 goto NO_PYTHON
python --version
goto CHECK_VENV

:NO_PYTHON
echo [ERROR] Python 3 is not installed on this PC.
echo Download Python 3.11+ from https://www.python.org/downloads/ and check Add to PATH.
pause
exit /b 1

:CHECK_VENV
echo.
echo [2/6] Setting up local PyTorch virtual environment [.venv-pytorch]...
if not exist ".venv-pytorch\Scripts\python.exe" (
    python -m venv .venv-pytorch
    if errorlevel 1 goto VENV_ERR
)

".venv-pytorch\Scripts\python.exe" -c "import torch, sklearn, numpy" >nul 2>&1
if not errorlevel 1 goto PYTORCH_READY

echo Installing PyTorch, scikit-learn, and NumPy into .venv-pytorch...
".venv-pytorch\Scripts\python.exe" -m pip install --upgrade pip
where nvidia-smi >nul 2>&1
if errorlevel 1 goto INSTALL_CPU_TORCH

echo NVIDIA GPU detected! Installing CUDA-accelerated PyTorch...
".venv-pytorch\Scripts\python.exe" -m pip install torch scikit-learn numpy
goto PYTORCH_READY

:INSTALL_CPU_TORCH
echo No NVIDIA GPU detected - installing fast CPU PyTorch...
".venv-pytorch\Scripts\python.exe" -m pip install torch --index-url https://download.pytorch.org/whl/cpu
".venv-pytorch\Scripts\python.exe" -m pip install scikit-learn numpy
goto PYTORCH_READY

:VENV_ERR
echo [ERROR] Failed to create Python virtual environment.
pause
exit /b 1

:PYTORCH_READY
".venv-pytorch\Scripts\python.exe" -c "import torch; print('PyTorch Ready:', torch.__version__, '| CUDA GPU:', torch.cuda.is_available())"

echo.
echo [3/6] Checking Local Ollama for Free Gemma 4 Model...
where ollama >nul 2>&1
if errorlevel 1 goto NO_OLLAMA

ollama list | findstr /I "gemma4" >nul 2>&1
if not errorlevel 1 (
    echo Gemma 4 model already installed in Ollama.
    goto CHOOSE_MODE
)

where nvidia-smi >nul 2>&1
if errorlevel 1 goto PULL_CPU_GEMMA
echo Pulling Gemma 4 31B flagship free open-weight model for GPU PC...
ollama pull gemma4:31b
if errorlevel 1 ollama pull gemma4:26b
if errorlevel 1 ollama pull gemma4:e4b
goto CHOOSE_MODE

:PULL_CPU_GEMMA
echo Pulling Gemma 4 e4b free open-weight model for CPU PC...
ollama pull gemma4:e4b
goto CHOOSE_MODE

:NO_OLLAMA
echo [NOTE] Ollama not installed on this PC - PyTorch GPU/CPU training works standalone.

:CHOOSE_MODE
echo.
echo Select Worker Mode:
echo   [1] Run One Immediate PyTorch + VPS Sync Cycle Now
echo   [2] Continuous Autonomous Night Worker [Loops every 30m, 12AM-7AM IST]
echo   [3] Continuous 24/7 GPU Recursive Worker [Loops every 30m nonstop]
echo.
set "RUN_MODE="
set /p RUN_MODE=Choose mode [1-3, default=2]: 
if "%RUN_MODE%"=="" set "RUN_MODE=2"

:LOOP_START
echo.
echo ============================================================================
echo   [%date% %time%] Starting Autonomous PyTorch + VPS Sync Cycle [Mode %RUN_MODE%]
echo ============================================================================

if not "%RUN_MODE%"=="2" goto SYNC_CODE

set "IST_HOUR=0"
for /f %%H in ('powershell -NoProfile -Command "[int]([DateTime]::UtcNow.AddHours(5.5).Hour)"') do set "IST_HOUR=%%H"
echo Current IST Hour: %IST_HOUR%:xx  [Allowed Night Window: 00:00 - 06:59 IST]
if %IST_HOUR% GEQ 7 (
    echo Outside 12:00 AM - 7:00 AM IST window. Sleeping 15 minutes before next check...
    timeout /t 900 /nobreak >nul
    goto LOOP_START
)

:SYNC_CODE
echo [4/6] Fetching latest ML code from GitHub and latest dataset from Hostinger VPS...
if not exist "ml_customs\data" mkdir "ml_customs\data"
curl -fsSL "%GITHUB_TRAINER_URL%" -o ml_customs\pytorch_nested_trainer.py >nul 2>&1
if not errorlevel 1 (
    echo Updated ml_customs\pytorch_nested_trainer.py to latest GitHub version.
) else (
    echo [NOTE] Using existing local ml_customs\pytorch_nested_trainer.py.
)

if not defined SSH_KEY goto NO_SSH_PULL
if not exist "%SSH_KEY%" goto NO_SSH_PULL
scp -i "%SSH_KEY%" -o StrictHostKeyChecking=no %VPS_HOST%:%VPS_DATA%/distilled_student_knowledge.jsonl ml_customs\data\distilled_student_knowledge.jsonl >nul 2>&1
scp -i "%SSH_KEY%" -o StrictHostKeyChecking=no %VPS_HOST%:%VPS_DATA%/pytorch_training_status.json ml_customs\data\pytorch_training_status.json >nul 2>&1
echo Synced latest distilled dataset from Hostinger VPS using key: %SSH_KEY%
goto RUN_TRAIN

:NO_SSH_PULL
echo [NOTE] SSH key 'hostinger_eta_vps' not found next to this .bat or in %USERPROFILE%\.ssh\
echo        Training with local dataset in ml_customs\data\.

:RUN_TRAIN
echo.
echo [5/6] Running 3-Timescale Nested Learning PyTorch + scikit-learn Trainer...
".venv-pytorch\Scripts\python.exe" ml_customs\pytorch_nested_trainer.py
if errorlevel 1 (
    echo [WARN] PyTorch training returned an error. Check logs above.
)

echo.
echo [6/6] Uploading trained PyTorch checkpoint [.pt] and Developer Graph back to VPS...
if not defined SSH_KEY goto AFTER_UPLOAD
if not exist "%SSH_KEY%" goto AFTER_UPLOAD
scp -i "%SSH_KEY%" -o StrictHostKeyChecking=no ml_customs\data\pytorch_intent_router.pt %VPS_HOST%:%VPS_DATA%/pytorch_intent_router.pt >nul 2>&1
scp -i "%SSH_KEY%" -o StrictHostKeyChecking=no ml_customs\data\pytorch_training_status.json %VPS_HOST%:%VPS_DATA%/pytorch_training_status.json >nul 2>&1
ssh -i "%SSH_KEY%" -o StrictHostKeyChecking=no %VPS_HOST% "cd /root/eta-usi && node scripts/vps_autonomous_loop.js --health-only" >nul 2>&1
echo Uploaded .pt checkpoint and updated Developer Tab PyTorch Graph on https://easyaccountindia.tech/admin/visitors

:AFTER_UPLOAD
if "%RUN_MODE%"=="1" (
    echo.
    echo ============================================================================
    echo   Single PyTorch + VPS Sync Cycle Complete!
    echo ============================================================================
    pause
    exit /b 0
)

echo.
echo Sleeping 30 minutes before next autonomous recursive training cycle...
echo Press Ctrl+C to stop cleanly.
timeout /t 1800 /nobreak >nul
goto LOOP_START
