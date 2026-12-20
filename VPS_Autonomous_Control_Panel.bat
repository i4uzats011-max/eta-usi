@echo off
title Cargo Logistics — Autonomous VPS Control Panel (KVM 4 / KVM 8)
color 0A

set SSH_KEY=C:\Users\USER\.ssh\hostinger_eta_vps
set VPS_HOST=root@200.97.180.55

:MENU
cls
echo ========================================================================
echo   CARGO LOGISTICS - 24/7 AUTONOMOUS VPS CONTROL PANEL (ZERO ANTIGRAVITY)
echo   Domain: https://easyaccountindia.tech   ^|   VPS: 200.97.180.55
echo ========================================================================
echo.
echo   [1] Live Status Check (KVM CPU/RAM, PyTorch, Master ML, Bot, Crons)
echo   [2] Run PyTorch + Master Recursive ML Cycle Now (--force)
echo   [3] Run 100%% Supabase Backup Now
echo   [4] Restart WhatsApp QR Bot (systemd)
echo   [5] Open Developer Dashboard (AI Pivot, PyTorch Graph & AI Chat)
echo   [6] Exit
echo.
set /p CHOICE=Select an option (1-6): 

if "%CHOICE%"=="1" goto STATUS
if "%CHOICE%"=="2" goto RUN_ML
if "%CHOICE%"=="3" goto BACKUP
if "%CHOICE%"=="4" goto RESTART_BOT
if "%CHOICE%"=="5" goto OPEN_DEV
if "%CHOICE%"=="6" exit /b 0
goto MENU

:STATUS
echo.
echo Fetching live VPS status...
ssh -i "%SSH_KEY%" -o StrictHostKeyChecking=no %VPS_HOST% "cd /root/eta-usi && echo '=== GIT HEAD ===' && git log -1 --oneline && echo '=== SERVICES ===' && for s in whatsapp-qr-bot ollama postgresql@17-main redis-server nginx; do echo \"  $s: $(systemctl is-active $s 2>/dev/null)\"; done && echo '=== BOT QR ===' && python3 -c 'import json; d=json.load(open(\"ml_customs/data/whatsapp_qr_status.json\")); print(\"  status:\", d.get(\"status\"))' && echo '=== PYTORCH ===' && python3 -c 'import json,os; p=\"ml_customs/data/pytorch_training_status.json\"; d=json.load(open(p)) if os.path.exists(p) else {}; print(\"  status:\", d.get(\"status\"), \"| last:\", d.get(\"istLabel\"), \"| valAcc:\", d.get(\"valAccuracyPct\"), \"| runs:\", d.get(\"totalRuns\"), \"| cores:\", d.get(\"cpuCoresDetected\"))' && echo '=== MASTER ML ===' && python3 -c 'import json,os; p=\"ml_customs/data/master_recursive_ml_state.json\"; d=json.load(open(p)) if os.path.exists(p) else {}; k=d.get(\"kvm4ResourcePolicy\") or {}; print(\"  master:\", d.get(\"status\"), \"| overfit:\", (d.get(\"antiOverfit\") or {}).get(\"overfitRisk\"), \"| KVM:\", k.get(\"mode\"), k.get(\"ramUsedPct\"), \"%% RAM\")' && echo '=== CRONTAB ===' && crontab -l"
echo.
pause
goto MENU

:RUN_ML
echo.
echo Running PyTorch + Master Recursive ML Autonomous Cycle (--force)...
ssh -i "%SSH_KEY%" -o StrictHostKeyChecking=no %VPS_HOST% "cd /root/eta-usi && node scripts/vps_autonomous_loop.js --force && cat ml_customs/data/pytorch_training_status.json"
echo.
pause
goto MENU

:BACKUP
echo.
echo Running 100%% PostgreSQL -> Supabase Backup...
ssh -i "%SSH_KEY%" -o StrictHostKeyChecking=no %VPS_HOST% "cd /root/eta-usi && node scripts/backup_postgres_to_supabase.js --trigger=manual_bat"
echo.
pause
goto MENU

:RESTART_BOT
echo.
echo Restarting WhatsApp QR Bot via systemd...
ssh -i "%SSH_KEY%" -o StrictHostKeyChecking=no %VPS_HOST% "systemctl restart whatsapp-qr-bot && sleep 5 && systemctl is-active whatsapp-qr-bot"
echo.
pause
goto MENU

:OPEN_DEV
start "" "https://easyaccountindia.tech/admin/visitors"
goto MENU
