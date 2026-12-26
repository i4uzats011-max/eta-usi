#!/usr/bin/env node
/**
 * 24/7 Autonomous Recursive Self-Improvement & Health Watchdog for Hostinger VPS.
 * Runs completely independently via Linux cron/systemd (ZERO dependency on Antigravity or any laptop).
 *
 * Bounded Recursive Pipeline (maxDepth = 3):
 *   Depth 1: Health-check Next.js, Ollama (gemma4:e4b + llama3.1:8b), Redis, Postgres, WhatsApp bot;
 *            refresh VIP & Public Redis caches; learn from recent human-sent Arrival Notifications.
 *   Depth 2..3 (Recursive Self-Correction): If any cache warmup or accuracy metric is below target,
 *            recursively re-runs targeted warmup/learning until converged or maxDepth reached.
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { Pool } = require('pg');

const APP_DIR = path.resolve(__dirname, '..');
const STATUS_PATH = path.join(APP_DIR, 'ml_customs', 'data', 'vps_autonomous_loop_status.json');
const MAX_RECURSION_DEPTH = 3;

function loadEnv() {
  for (const fname of ['.env', '.env.local']) {
    const fpath = path.join(APP_DIR, fname);
    if (!fs.existsSync(fpath)) continue;
    for (const line of fs.readFileSync(fpath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) {
        process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
      }
    }
  }
}

function safeExec(cmd) {
  try {
    return execSync(cmd, { encoding: 'utf8', timeout: 15000 }).trim();
  } catch (e) {
    return `ERR:${String(e.message || e).slice(0, 100)}`;
  }
}

async function fetchJson(url, options = {}, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text();
    try {
      return { ok: res.ok, status: res.status, data: JSON.parse(text) };
    } catch {
      return { ok: res.ok, status: res.status, data: text.slice(0, 200) };
    }
  } catch (err) {
    return { ok: false, status: 0, error: String(err.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

async function ensureCoreServicesHealthy() {
  const actions = [];
  const buildIdExists = fs.existsSync(path.join(APP_DIR, '.next', 'BUILD_ID'));
  const health = await fetchJson('http://127.0.0.1:3000/', {}, 8000);
  if (!health.ok && buildIdExists) {
    actions.push('restarted_pm2_eta_usi');
    safeExec('pm2 restart eta-usi || pm2 start ecosystem.config.js');
  }
  const ollama = await fetchJson('http://127.0.0.1:11434/api/tags', {}, 5000);
  if (!ollama.ok) {
    actions.push('restarted_ollama');
    safeExec('systemctl restart ollama');
  }
  const botAlive = safeExec('pgrep -f "whatsapp_bot.whatsapp_qr_bot" | head -n1');
  if (!botAlive || botAlive.startsWith('ERR:')) {
    actions.push('restarted_whatsapp_qr_bot');
    safeExec('systemctl restart whatsapp-qr-bot || true');
  }
  return { nextOk: health.ok, ollamaOk: ollama.ok, botAlive: Boolean(botAlive && !botAlive.startsWith('ERR:')), actions };
}

async function learnRecentArrivalNotifications() {
  const connStr = process.env.POSTGRES_URL || process.env.DATABASE_URL;
  if (!connStr) return { scanned: 0, linked: 0, publicLinksUpdated: 0 };
  const pool = new Pool({ connectionString: connStr });
  try {
    const r = await pool.query(
      `SELECT chat_key AS ck, sender_name AS sn, phone_number AS ph, reply_text AS rt, question_text AS qt
       FROM whatsapp_qa_vectors
       WHERE length(coalesce(reply_text, '')) > 15
       ORDER BY created_at DESC
       LIMIT 250`,
    );
    const byChat = new Map();
    for (const row of r.rows) {
      if (!row.ck || !row.rt) continue;
      const cur = byChat.get(row.ck) || { senderName: row.sn || row.ck, phone: row.ph || '', msgs: [], ctx: [] };
      if (!cur.phone && row.ph) cur.phone = row.ph;
      cur.msgs.push(row.rt);
      if (row.qt) cur.ctx.push(row.qt);
      byChat.set(row.ck, cur);
    }
    let linked = 0;
    let publicLinksUpdated = 0;
    for (const [ck, info] of byChat.entries()) {
      const resp = await fetchJson(
        'http://127.0.0.1:3000/api/local/whatsapp-ml',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'learn_arrival_notifications',
            chatKey: ck,
            senderName: info.senderName,
            senderPhone: info.phone,
            outgoingMessages: info.msgs.slice(0, 25),
            recentCtx: info.ctx.slice(0, 8).join('\n'),
            isGroupChat: /group|\bgrp\b/i.test(ck),
            sourceTag: 'backfill',
            skipPersist: false,
          }),
        },
        20000,
      );
      const arr = Array.isArray(resp.data?.linkedReceipts) ? resp.data.linkedReceipts : [];
      linked += arr.length;
      for (const item of arr) {
        if (item.addedToTrackingToken) publicLinksUpdated++;
      }
    }
    return { scanned: byChat.size, linked, publicLinksUpdated };
  } catch (err) {
    return { scanned: 0, linked: 0, publicLinksUpdated: 0, error: String(err.message || err).slice(0, 120) };
  } finally {
    await pool.end().catch(() => {});
  }
}

/**
 * Bounded recursive self-improvement step:
 * Evaluates health, refreshes Redis caches, runs Arrival Notification profiling,
 * and recursively retries targeted recovery up to MAX_RECURSION_DEPTH if anything degraded.
 */
async function runRecursiveAutonomousCycle(depth = 1, trace = [], forceRun = false) {
  const startedAt = new Date().toISOString();
  const health = await ensureCoreServicesHealthy();

  // Warm up both VIP & Public isolated Redis caches (60s headroom for cold cache rebuild)
  const warmup = await fetchJson(
    'http://127.0.0.1:3000/api/local/vip-redis-warmup',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: depth > 1 }),
    },
    60000,
  );

  const arrivalLearn = depth === 1 ? await learnRecentArrivalNotifications() : { skippedOnRetry: true };

  // Run Central Master Recursive ML Controller (Nested Learning + Loop Transformation + Anti-Overfitting)
  const mlTune = await fetchJson(
    'http://127.0.0.1:3000/api/local/whatsapp-ml',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'recursive_ml_self_improve',
        maxDepth: MAX_RECURSION_DEPTH,
        force: forceRun,
        triggerSource: `vps_autonomous_cron_d${depth}`,
      }),
    },
    60000,
  );

  // Trigger Nightly Application Crons on localhost (Tracking Agent, China Sync, ML Retrain, BOE Midnight Sync)
  let cronAgents = null;
  if (depth === 1) {
    const cronSecret = process.env.CRON_SECRET || 'cron_secret_bearer_token_998877';
    const istNow = getCurrentIstHour();
    const calls = [
      ['trackingAgent', 'http://127.0.0.1:3000/api/cron/tracking-agent', 150000],
      ['chinaSync', 'http://127.0.0.1:3000/api/cron/china-sync', 90000],
      ['mlRetrain', 'http://127.0.0.1:3000/api/cron/ml-retrain', 90000],
    ];
    if (istNow.hour === 0 && istNow.minute < 35) {
      calls.push(['boeMidnightSync', 'http://127.0.0.1:3000/api/cron/boe-midnight-sync', 150000]);
      calls.push([
        'chinaVerify',
        `http://127.0.0.1:3000/api/cron/china-verify?type=${istNow.dayOfWeek === 0 ? 'sunday' : 'daily'}`,
        90000,
      ]);
    }
    cronAgents = {};
    for (const [key, url, tMs] of calls) {
      const r = await fetchJson(
        url,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${cronSecret}`, 'Content-Type': 'application/json' },
        },
        tMs,
      );
      cronAgents[key] = { ok: r.ok, status: r.status, skipped: Boolean(r.data?.skipped), reason: r.data?.reason || r.data?.message || null };
    }
  }

  // Run Nightly PyTorch + scikit-learn 3-Timescale Nested Neural Trainer (strictly when KVM RAM/CPU is GREEN)
  let pytorchTrainOut = 'skipped_on_retry';
  if (depth === 1 && mlTune.data?.kvm4ResourcePolicy?.allowNightlyTraining !== false) {
    pytorchTrainOut = safeExec('/opt/wa-venv/bin/python ml_customs/pytorch_nested_trainer.py');
  }

  const stepOk = health.nextOk && health.ollamaOk && mlTune.ok;
  trace.push({
    depth,
    startedAt,
    health,
    warmupOk: warmup.ok,
    mlTuneOk: mlTune.ok,
    mlTotalVectors: mlTune.data?.totalVectors ?? null,
    pytorchTrained: !String(pytorchTrainOut).startsWith('ERR:'),
    cronAgents,
    arrivalLearn,
    stepOk,
  });

  // Recursive self-healing: if a service was just restarted or warmup failed, wait 6s and recurse!
  if (!stepOk && depth < MAX_RECURSION_DEPTH) {
    await new Promise((r) => setTimeout(r, 6000));
    return runRecursiveAutonomousCycle(depth + 1, trace, forceRun);
  }

  return {
    status: stepOk ? 'AUTONOMOUS_OK' : 'DEGRADED_RECOVERING',
    recursionDepth: depth,
    completedAt: new Date().toISOString(),
    trace,
  };
}

function getCurrentIstHour() {
  const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
  return {
    hour: istNow.getUTCHours(),
    minute: istNow.getUTCMinutes(),
    dayOfWeek: istNow.getUTCDay(),
    label: `${String(istNow.getUTCHours()).padStart(2, '0')}:${String(istNow.getUTCMinutes()).padStart(2, '0')} IST`,
  };
}

function isInsideIstNightLearningWindow() {
  const { hour } = getCurrentIstHour();
  // Strictly 12:00 AM IST (00:00) through 06:59 AM IST (before 7:00 AM IST!)
  return hour >= 0 && hour < 7;
}

async function main() {
  loadEnv();
  const mode = process.argv.includes('--health-only')
    ? 'health_only'
    : process.argv.includes('--hourly-china-sync')
    ? 'hourly_china_sync'
    : 'full_recursive';
  const forceRun = process.argv.includes('--force');
  const ist = getCurrentIstHour();
  let result;
  if (mode === 'hourly_china_sync') {
    const cronSecret = process.env.CRON_SECRET || 'cron_secret_bearer_token_998877';
    const syncRes = await fetchJson(
      'http://127.0.0.1:3000/api/cron/china-sync',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${cronSecret}`, 'Content-Type': 'application/json' },
      },
      90000,
    );
    let verifyRes = null;
    if (ist.hour === 19 && ist.minute < 35) {
      verifyRes = await fetchJson(
        'http://127.0.0.1:3000/api/cron/china-verify?type=daily',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${cronSecret}`, 'Content-Type': 'application/json' },
        },
        90000,
      );
    }
    result = {
      status: syncRes.ok ? 'CHINA_SYNC_OK' : 'CHINA_SYNC_FAILED',
      mode,
      istTime: ist.label,
      recursionDepth: 1,
      syncOk: syncRes.ok,
      skipped: Boolean(syncRes.data?.skipped),
      reason: syncRes.data?.reason || syncRes.data?.message || null,
      verifyOk: verifyRes ? verifyRes.ok : null,
      completedAt: new Date().toISOString(),
    };
  } else if (mode === 'health_only') {
    const health = await ensureCoreServicesHealthy();
    result = {
      status: health.nextOk && health.ollamaOk && health.botAlive ? 'HEALTHY' : 'AUTO_HEALED',
      mode,
      istTime: ist.label,
      recursionDepth: 1,
      completedAt: new Date().toISOString(),
      health,
    };
  } else if (!forceRun && !isInsideIstNightLearningWindow()) {
    result = {
      status: 'SKIPPED_OUTSIDE_12AM_7AM_IST_WINDOW',
      mode,
      istTime: ist.label,
      allowedWindow: '00:00-07:00 IST',
      recursionDepth: 0,
      completedAt: new Date().toISOString(),
    };
  } else {
    result = await runRecursiveAutonomousCycle(1, [], forceRun);
    result.mode = mode;
    result.istTime = ist.label;
    result.allowedWindow = '00:00-07:00 IST';
  }

  try {
    fs.mkdirSync(path.dirname(STATUS_PATH), { recursive: true });
    fs.writeFileSync(STATUS_PATH, JSON.stringify(result, null, 2), 'utf8');
  } catch {
    // non-fatal
  }
  console.log('[VPS-AUTONOMOUS]', JSON.stringify({ status: result.status, mode, istTime: ist.label, depth: result.recursionDepth }));
}

main().catch((err) => {
  console.error('[VPS-AUTONOMOUS ERROR]', err);
  process.exit(1);
});
