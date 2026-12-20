@echo off
setlocal enabledelayedexpansion
title Cargo Logistics — Local GPU/CPU PyTorch + Gemma 4 Autonomous Worker (VPS Synced)
color 0B

cd /d "%~dp0"
set SSH_KEY=C:\Users\USER\.ssh\hostinger_eta_vps
set VPS_HOST=root@200.97.180.55
set VPS_DATA=/root/eta-usi/ml_customs/data

echo ============================================================================
echo   CARGO LOGISTICS - LOCAL GPU/CPU PYTORCH AUTONOMOUS WORKER (VPS SYNCED)
echo   - Auto-uses Local NVIDIA GPU (CUDA) or Multi-Core CPU for PyTorch
echo   - Auto-pulls latest Gemma 4 flagship free model on Ollama (if installed)
echo   - Syncs FROM Hostinger VPS -> Trains Recursively -> Uploads .pt + Graph
echo ============================================================================
echo.

echo [1/6] Checking Python installation...
where python >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Python 3 is not installed on this PC.
    echo Download Python 3.11+ from https://www.python.org/downloads/ and check "Add to PATH".
    pause
    exit /b 1
)
python --version

echo.
echo [2/6] Setting up local PyTorch virtual environment (.venv-pytorch)...
if not exist ".venv-pytorch\Scripts\python.exe" (
    python -m venv .venv-pytorch
    if errorlevel 1 (
        echo [ERROR] Failed to create virtual environment.
        pause
        exit /b 1
    )
)

".venv-pytorch\Scripts\python.exe" -c "import torch, sklearn, numpy" >nul 2>&1
if errorlevel 1 (
    echo Installing PyTorch, scikit-learn, and NumPy into .venv-pytorch...
    where nvidia-smi >nul 2>&1
    if !errorlevel! equ 0 (
        echo NVIDIA GPU detected! Installing CUDA-accelerated PyTorch...
        ".venv-pytorch\Scripts\pip.exe" install --upgrade pip
        ".venv-pytorch\Scripts\pip.exe" install torch scikit-learn numpy
    ) else (
        echo No NVIDIA GPU detected - installing fast CPU PyTorch...
        ".venv-pytorch\Scripts\pip.exe" install --upgrade pip
        ".venv-pytorch\Scripts\pip.exe" install torch --index-url https://download.pytorch.org/whl/cpu
        ".venv-pytorch\Scripts\pip.exe" install scikit-learn numpy
    )
)

echo.
echo [3/6] Checking Local Ollama for Highest Free Open-Weight Gemma 4 Model...
where ollama >nul 2>&1
if !errorlevel! equ 0 (
    echo Ollama detected! Ensuring free Gemma 4 (26B MoE / 31B flagship or e4b) is ready...
    ollama list | findstr /I "gemma4" >nul 2>&1
    if !errorlevel! neq 0 (
        where nvidia-smi >nul 2>&1
        if !errorlevel! equ 0 (
            echo Pulling Gemma 4 26B MoE (free open-weight flagship for GPU PC)...
            ollama pull gemma4:26b || ollama pull gemma4:e4b
        ) else (
            echo Pulling Gemma 4 e4b (free open-weight for CPU PC)...
            ollama pull gemma4:e4b
        )
    ) else (
        echo Gemma 4 model already installed in Ollama.
    )
) else (
    echo [NOTE] Ollama not installed on this PC (optional - PyTorch training works standalone).
)

echo.
echo Select Worker Mode:
echo   [1] Run One Immediate PyTorch + VPS Sync Cycle Now
echo   [2] Continuous Autonomous Recursive Night Worker (Loops every 30m, 12AM-7AM IST)
echo   [3] Continuous 24/7 GPU Recursive Worker (Loops every 30m nonstop on this PC)
echo.
set /p RUN_MODE=Choose mode (1-3, default=2): 
if "%RUN_MODE%"=="" set RUN_MODE=2

:LOOP_START
echo.
echo ============================================================================
echo   [%date% %time%] Starting Autonomous PyTorch + VPS Sync Cycle (Mode %RUN_MODE%)
echo ============================================================================

if "%RUN_MODE%"=="2" (
    for /f %%H in ('powershell -NoProfile -Command "[int]([DateTime]::UtcNow.AddHours(5.5).Hour)"') do set IST_HOUR=%%H
    echo Current IST Hour: !IST_HOUR!:xx (Allowed Night Window: 00:00 - 06:59 IST)
    if !IST_HOUR! GEQ 7 (
        echo Outside 12:00 AM - 7:00 AM IST window. Sleeping 15 minutes before next check...
        timeout /t 900 /nobreak >nul
        goto LOOP_START
    )
)

echo [4/6] Pulling latest distilled dataset & PyTorch history from Hostinger VPS...
if not exist "ml_customs\data" mkdir "ml_customs\data"
if exist "%SSH_KEY%" (
    scp -i "%SSH_KEY%" -o StrictHostKeyChecking=no %VPS_HOST%:%VPS_DATA%/distilled_student_knowledge.jsonl ml_customs\data\distilled_student_knowledge.jsonl >nul 2>&1
    scp -i "%SSH_KEY%" -o StrictHostKeyChecking=no %VPS_HOST%:%VPS_DATA%/pytorch_training_status.json ml_customs\data\pytorch_training_status.json >nul 2>&1
    echo Synced latest data from Hostinger VPS.
) else (
    echo [NOTE] SSH key not found at %SSH_KEY% - training using local ml_customs\data files.
)

echo [5/6] Running 3-Timescale Nested Learning PyTorch + scikit-learn Trainer (GPU/CPU)...
".venv-pytorch\Scripts\python.exe" ml_customs\pytorch_nested_trainer.py
if errorlevel 1 (
    echo [WARN] PyTorch training returned an error. Will retry next cycle.
)

echo [6/6] Uploading trained PyTorch checkpoint (.pt) and Developer Graph back to VPS...
if exist "%SSH_KEY%" (
    scp -i "%SSH_KEY%" -o StrictHostKeyChecking=no ml_customs\data\pytorch_intent_router.pt %VPS_HOST%:%VPS_DATA%/pytorch_intent_router.pt >nul 2>&1
    scp -i "%SSH_KEY%" -o StrictHostKeyChecking=no ml_customs\data\pytorch_training_status.json %VPS_HOST%:%VPS_DATA%/pytorch_training_status.json >nul 2>&1
    ssh -i "%SSH_KEY%" -o StrictHostKeyChecking=no %VPS_HOST% "cd /root/eta-usi && node scripts/vps_autonomous_loop.js --health-only" >nul 2>&1
    echo Uploaded .pt checkpoint & refreshed Developer Tab PyTorch Graph on https://easyaccountindia.tech/admin/visitors
)

if "%RUN_MODE%"=="1" (
    echo.
    echo Single PyTorch + VPS Sync Cycle Complete!
    pause
    exit /b 0
)

echo Sleeping 30 minutes before next autonomous recursive training cycle...
timeout /t 1800 /nobreak >nul
goto LOOP_START
