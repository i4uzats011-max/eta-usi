import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { execFileSync, spawn } from 'child_process';
import { getAuthenticatedUser, isAnyAuthenticated } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import { isPostgresEnabled, pgQuery } from '@/lib/postgres';
import WhatsappQaVector from '@/models/WhatsappQaVector';
import {
  analyzeAndRespondWhatsappQuery,
  learnWhatsappHumanReply,
} from '@/lib/whatsappVectorMlModel';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const DATA_DIR = path.join(process.cwd(), 'ml_customs', 'data');
const QR_STATUS_PATH = path.join(DATA_DIR, 'whatsapp_qr_status.json');
const QR_IMAGE_PATH = path.join(DATA_DIR, 'whatsapp_qr.png');
const BOT_CONFIG_PATH = path.join(DATA_DIR, 'whatsapp_bot_config.json');
const BOT_PID_PATH = path.join(DATA_DIR, 'whatsapp_bot.pid');
const MANUAL_OUTBOX_PATH = path.join(DATA_DIR, 'whatsapp_manual_outbox.json');
const NOTIFICATION_QUEUE_PATH = path.join(DATA_DIR, 'whatsapp_notification_queue.json');
const KNOWN_CHATS_PATH = path.join(DATA_DIR, 'whatsapp_known_chats.json');
const SESSION_DIR = path.join(DATA_DIR, 'whatsapp_session');

function normalizeBroadcastPhone(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `91${digits}`;
  if (digits.length === 11 && /^1[3-9]\d{9}$/.test(digits)) return `86${digits}`;
  if (digits.length >= 11 && digits.length <= 13) return digits;
  return '';
}

async function collectAllWhatsappBroadcastContacts(): Promise<Array<{ phone: string; chatKey: string; name: string; source: string }>> {
  const map = new Map<string, { phone: string; chatKey: string; name: string; source: string }>();
  const addEntry = (rawPhone: string, name?: string, chatKey?: string, source = 'db') => {
    const phone = normalizeBroadcastPhone(rawPhone);
    if (!phone) return;
    const dedupeKey = phone.slice(-10);
    if (!map.has(dedupeKey)) {
      map.set(dedupeKey, {
        phone,
        chatKey: chatKey || name || phone,
        name: name || phone,
        source,
      });
    }
  };

  if (isPostgresEnabled()) {
    const queries = [
      pgQuery<any>(`SELECT phone_number, chat_key, raw_doc->>'senderName' AS sname FROM whatsapp_chat_profiles WHERE phone_number IS NOT NULL AND phone_number <> '' LIMIT 1000`).catch(() => ({ rows: [] })),
      pgQuery<any>(`SELECT phone_number, chat_key, raw_doc->>'senderName' AS sname FROM whatsapp_qa_vectors WHERE phone_number IS NOT NULL AND phone_number <> '' LIMIT 1000`).catch(() => ({ rows: [] })),
      pgQuery<any>(`SELECT phone, COALESCE(party, main_marka) AS pname FROM warehouse_receipts WHERE phone IS NOT NULL AND phone <> '' LIMIT 2000`).catch(() => ({ rows: [] })),
      pgQuery<any>(`SELECT mobile_no, raw_doc->>'whatsapp' AS wa, name FROM accounting_ledgers WHERE mobile_no IS NOT NULL OR raw_doc->>'whatsapp' IS NOT NULL LIMIT 1000`).catch(() => ({ rows: [] })),
      pgQuery<any>(`SELECT raw_doc->>'phone' AS phone, raw_doc->>'name' AS rname FROM receipt_trackings WHERE raw_doc->>'phone' IS NOT NULL LIMIT 1000`).catch(() => ({ rows: [] })),
    ];
    const [chatProfs, qaVecs, whRecs, ledgers, trackings] = await Promise.all(queries);
    for (const r of chatProfs.rows) addEntry(r.phone_number, r.sname, r.chat_key, 'whatsapp_profile');
    for (const r of qaVecs.rows) addEntry(r.phone_number, r.sname, r.chat_key, 'whatsapp_history');
    for (const r of whRecs.rows) addEntry(r.phone, r.pname, r.pname, 'warehouse_receipt');
    for (const r of ledgers.rows) {
      addEntry(r.wa || r.mobile_no, r.name, r.name, 'accounting_ledger');
    }
    for (const r of trackings.rows) addEntry(r.phone, r.rname, r.rname, 'tracking_link');
  }

  const knownChats = readJsonSafe<any[]>(KNOWN_CHATS_PATH, []);
  for (const kc of knownChats) {
    if (kc?.phone) addEntry(kc.phone, kc.name || kc.chatKey, kc.chatKey, 'whatsapp_sidebar');
  }

  return Array.from(map.values());
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
    }
  } catch {
    // ignore malformed json mid-write
  }
  return fallback;
}

function isPidRunning(pid: number): boolean {
  if (!pid || !Number.isFinite(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function resolvePythonCommand(): { cmd: string; prefixArgs: string[] } {
  const userProfile = process.env.USERPROFILE || 'C:\\Users\\USER';
  const localAppData = process.env.LOCALAPPDATA || path.join(userProfile, 'AppData', 'Local');
  const explicit = [
    process.env.PYTHON_EXECUTABLE || '',
    '/opt/wa-venv/bin/python',
    path.join(process.cwd(), '.venv-wa', 'bin', 'python'),
    path.join(localAppData, 'Programs', 'Python', 'Python314', 'python.exe'),
    path.join(localAppData, 'Programs', 'Python', 'Python313', 'python.exe'),
    path.join(localAppData, 'Programs', 'Python', 'Python312', 'python.exe'),
    path.join(localAppData, 'Programs', 'Python', 'Python311', 'python.exe'),
    'C:\\Python314\\python.exe',
    'C:\\Python312\\python.exe',
  ].filter(Boolean);

  for (const cand of explicit) {
    if (fs.existsSync(cand)) return { cmd: cand, prefixArgs: [] };
  }
  // Prefer Windows `py -3` launcher before bare `python` (which may trigger MS Store stub)
  if (process.platform === 'win32') {
    return { cmd: 'py', prefixArgs: ['-3'] };
  }
  return { cmd: 'python3', prefixArgs: [] };
}

function isAnyBotRunning(): boolean {
  try {
    const pidFileVal = fs.existsSync(BOT_PID_PATH) ? Number(fs.readFileSync(BOT_PID_PATH, 'utf-8').trim()) : 0;
    if (isPidRunning(pidFileVal)) return true;
    const statusVal = readJsonSafe<any>(QR_STATUS_PATH, {});
    if (isPidRunning(Number(statusVal?.pid || 0))) return true;
    if (process.platform !== 'win32') {
      const out = execFileSync('pgrep', ['-f', 'whatsapp_bot.whatsapp_qr_bot'], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      return out.length > 0;
    }
  } catch {
    // pgrep exits 1 when no process matches
  }
  return false;
}

function killBotIfRunning() {
  try {
    const statusVal = readJsonSafe<any>(QR_STATUS_PATH, {});
    const statusPid = Number(statusVal?.pid || 0);
    if (statusPid && isPidRunning(statusPid)) {
      try {
        process.kill(statusPid);
      } catch {
        // ignore
      }
    }
    if (fs.existsSync(BOT_PID_PATH)) {
      const pid = Number(fs.readFileSync(BOT_PID_PATH, 'utf-8').trim());
      if (pid && isPidRunning(pid)) {
        try {
          process.kill(pid);
        } catch {
          // ignore
        }
      }
      fs.unlinkSync(BOT_PID_PATH);
    }
    if (process.platform !== 'win32') {
      try {
        execFileSync('pkill', ['-9', '-f', 'whatsapp_bot.whatsapp_qr_bot'], { stdio: 'ignore' });
      } catch {
        // ignore when none running
      }
    }
  } catch {
    // ignore
  }
}

/**
 * STRICT PRIVATE ENDPOINT (`private is always true`):
 * Public users receive 401 Unauthorized.
 */
export async function GET(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return NextResponse.json(
      { error: 'Private Employee Access Only. Public access is strictly disabled.' },
      { status: 401 }
    );
  }

  const user = getAuthenticatedUser(req);
  const isVercel = process.env.VERCEL === '1';

  await connectToDatabase().catch(() => {});
  const [totalVectors, humanLearnedCount, recentVectors, syncedChats] = await Promise.all([
    WhatsappQaVector.countDocuments({}).catch(() => 0),
    WhatsappQaVector.countDocuments({ learnedFromHuman: true }).catch(() => 0),
    WhatsappQaVector.find({})
      .sort({ createdAt: -1 })
      .limit(20)
      .select('chatKey senderName phoneNumber messageType questionText replyText replySource confidenceScore wasRepliedByBot learnedFromHuman extractedMarkas extractedContainers extractedReceipts partyVerifiedMatch createdAt')
      .lean()
      .catch(() => []),
    WhatsappQaVector.find({ messageType: { $in: ['chat_history_sync', 'text', 'image', 'document', 'voice'] } })
      .sort({ createdAt: -1 })
      .limit(60)
      .select('chatKey senderName phoneNumber messageType questionText replyText extractedReceipts extractedContainers extractedMarkas partyVerifiedMatch createdAt')
      .lean()
      .catch(() => []),
  ]);

  if (isVercel) {
    return NextResponse.json({
      success: true,
      privateOnly: true,
      isVercel: true,
      user,
      status: 'local_only_redirect',
      detail: 'WhatsApp Web QR automation runs exclusively on your Local 24/7 Machine — blocked on Vercel.',
      botRunning: false,
      mlModeEnabled: true,
      confidenceThreshold: 0.72,
      passiveLearnEnabled: true,
      antiLeakFirewallAlwaysOn: true,
      qrImageDataUrl: null,
      events: [],
      pendingSilentChats: [],
      totalVectors,
      humanLearnedCount,
      recentVectors,
    });
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });
  const cfg = readJsonSafe(BOT_CONFIG_PATH, {
    mlModeEnabled: true,
    confidenceThreshold: 0.50,
    passiveLearnEnabled: true,
    billingGroupName: 'bill',
    loginMode: 'qr',
    pairingPhone: '',
    dataSyncMode: 'sync_all',
  });
  const dataSyncMode = (cfg as any).dataSyncMode === 'no_copy' ? 'no_copy' : 'sync_all';
  const syncedProfiles = await (async () => {
    try {
      const [{ isPostgresEnabled }, { getPgCollection }] = await Promise.all([
        import('@/lib/postgres'),
        import('@/lib/pgModelAdapter'),
      ]);
      if (!isPostgresEnabled()) return [];
      const col = getPgCollection('whatsapp_chat_profiles');
      return await col
        .find({})
        .sort({ lastInteractionAt: -1 })
        .limit(25)
        .toArray();
    } catch {
      return [];
    }
  })();
  const notifQueue = readJsonSafe<any[]>(NOTIFICATION_QUEUE_PATH, []);
  const pendingBroadcastCount = Array.isArray(notifQueue)
    ? notifQueue.filter((j) => j?.kind === 'PUBLIC_BROADCAST').length
    : 0;
  const broadcastContacts = await collectAllWhatsappBroadcastContacts().catch(() => []);
  const qrStatus = readJsonSafe<any>(QR_STATUS_PATH, {
    status: 'stopped',
    detail: 'Click Load / Start WhatsApp QR to launch local Chromium session.',
    pairingCode: '',
    loginMode: (cfg as any).loginMode || 'qr',
    events: [],
    pendingSilentChats: [],
    updatedAt: null,
    pid: 0,
  });

  let pid = Number(qrStatus.pid || 0);
  if (!pid && fs.existsSync(BOT_PID_PATH)) {
    pid = Number(fs.readFileSync(BOT_PID_PATH, 'utf-8').trim()) || 0;
  }
  const botRunning = isPidRunning(pid) || isAnyBotRunning();

  let effectiveStatus = qrStatus.status || 'stopped';
  if (!botRunning && (effectiveStatus === 'connected' || effectiveStatus === 'qr_ready' || effectiveStatus === 'pairing_ready' || effectiveStatus === 'loading')) {
    effectiveStatus = 'stopped';
  }

  let qrImageDataUrl: string | null = null;
  if (botRunning && effectiveStatus === 'qr_ready' && fs.existsSync(QR_IMAGE_PATH)) {
    try {
      const buf = fs.readFileSync(QR_IMAGE_PATH);
      if (buf.length > 200) {
        qrImageDataUrl = `data:image/png;base64,${buf.toString('base64')}`;
      }
    } catch {
      qrImageDataUrl = null;
    }
  }

  return NextResponse.json({
    success: true,
    privateOnly: true,
    isVercel: false,
    user,
    status: effectiveStatus,
    detail: qrStatus.detail || '',
    pairingCode: botRunning && effectiveStatus === 'pairing_ready' ? qrStatus.pairingCode || '' : '',
    loginMode: (cfg as any).loginMode || qrStatus.loginMode || 'qr',
    pairingPhone: (cfg as any).pairingPhone || '',
    accountOwnerPhone: qrStatus.accountOwnerPhone || '',
    dataSyncMode,
    updatedAt: qrStatus.updatedAt || null,
    botRunning,
    mlModeEnabled: Boolean(cfg.mlModeEnabled),
    confidenceThreshold: Number(cfg.confidenceThreshold ?? 0.50),
    passiveLearnEnabled: Boolean(cfg.passiveLearnEnabled ?? true),
    billingGroupName: String((cfg as any).billingGroupName ?? 'bill'),
    antiLeakFirewallAlwaysOn: true,
    antiBanHumanBehaviorActive: true,
    pendingNotificationCount: Array.isArray(notifQueue) ? notifQueue.length : 0,
    pendingBroadcastCount,
    broadcastContactsCount: broadcastContacts.length,
    qrImageDataUrl,
    events: Array.isArray(qrStatus.events) ? qrStatus.events : [],
    pendingSilentChats: Array.isArray(qrStatus.pendingSilentChats) ? qrStatus.pendingSilentChats : [],
    totalVectors,
    humanLearnedCount,
    recentVectors,
    syncedChats: dataSyncMode === 'sync_all' ? syncedChats : [],
    syncedProfiles,
  });
}

export async function POST(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return NextResponse.json(
      { error: 'Private Employee Access Only. Public access is strictly disabled.' },
      { status: 401 }
    );
  }

  try {
    const body = await req.json();
    const action = String(body?.action || '');

    if (action === 'test_query') {
      await connectToDatabase().catch(() => {});
      const messageText = String(body?.messageText || '').trim();
      const res = await analyzeAndRespondWhatsappQuery({
        chatKey: 'employee_sandbox_test',
        senderName: getAuthenticatedUser(req).username,
        messageText,
        dryRun: true,
      });
      return NextResponse.json({ success: true, testResult: res });
    }

    if (process.env.VERCEL === '1') {
      return NextResponse.json(
        { error: 'WhatsApp browser & daemon control only runs on your local machine (never Vercel).' },
        { status: 403 }
      );
    }

    fs.mkdirSync(DATA_DIR, { recursive: true });

    if (action === 'get_broadcast_numbers') {
      const contacts = await collectAllWhatsappBroadcastContacts();
      return NextResponse.json({ success: true, total: contacts.length, contacts });
    }

    if (action === 'clear_broadcast_queue') {
      const queue = readJsonSafe<any[]>(NOTIFICATION_QUEUE_PATH, []);
      const kept = queue.filter((j) => j?.kind !== 'PUBLIC_BROADCAST');
      fs.writeFileSync(NOTIFICATION_QUEUE_PATH, JSON.stringify(kept, null, 2), 'utf-8');
      return NextResponse.json({ success: true, clearedCount: queue.length - kept.length, remainingCount: kept.length });
    }

    if (action === 'send_public_broadcast') {
      const messageText = String(body?.messageText || '').trim();
      if (!messageText) {
        return NextResponse.json({ error: 'Public broadcast message text is required.' }, { status: 400 });
      }
      const allContacts = await collectAllWhatsappBroadcastContacts();
      const customRaw = String(body?.customNumbers || '');
      const selectedPhones: string[] = Array.isArray(body?.selectedPhones)
        ? body.selectedPhones.map((p: any) => normalizeBroadcastPhone(String(p))).filter(Boolean)
        : [];

      const finalMap = new Map<string, { phone: string; chatKey: string; name: string }>();
      if (selectedPhones.length > 0) {
        for (const sp of selectedPhones) {
          const found = allContacts.find((c) => c.phone.slice(-10) === sp.slice(-10));
          finalMap.set(sp.slice(-10), {
            phone: sp,
            chatKey: found?.chatKey || sp,
            name: found?.name || sp,
          });
        }
      } else {
        for (const c of allContacts) {
          finalMap.set(c.phone.slice(-10), { phone: c.phone, chatKey: c.chatKey, name: c.name });
        }
      }
      for (const tok of customRaw.split(/[\s,;\n]+/)) {
        const p = normalizeBroadcastPhone(tok);
        if (p && !finalMap.has(p.slice(-10))) {
          finalMap.set(p.slice(-10), { phone: p, chatKey: p, name: p });
        }
      }

      if (finalMap.size === 0) {
        return NextResponse.json({ error: 'No valid mobile numbers found to broadcast.' }, { status: 400 });
      }

      const existingQueue = readJsonSafe<any[]>(NOTIFICATION_QUEUE_PATH, []);
      const existingKeys = new Set(
        existingQueue
          .filter((j) => j?.kind === 'PUBLIC_BROADCAST' && j?.messageText === messageText)
          .map((j) => String(j.phone || '').slice(-10)),
      );
      const nowSec = Math.floor(Date.now() / 1000);
      let queuedCount = 0;
      let offsetSec = 0;
      for (const [k10, item] of finalMap.entries()) {
        if (existingKeys.has(k10)) continue;
        existingQueue.push({
          kind: 'PUBLIC_BROADCAST',
          source: 'PUBLIC_BROADCAST_1BY1',
          partyVerified100Pct: true,
          chatKey: item.chatKey,
          phone: item.phone,
          name: item.name,
          messageText,
          notBeforeTs: nowSec + offsetSec,
          queuedBy: getAuthenticatedUser(req).username,
          queuedAt: new Date().toISOString(),
        });
        queuedCount++;
        // Anti-Ban Human Stagger: 55-115s + periodic breaks handled in Python daemon
        offsetSec += 55 + Math.floor(Math.random() * 60);
      }

      fs.writeFileSync(NOTIFICATION_QUEUE_PATH, JSON.stringify(existingQueue, null, 2), 'utf-8');
      return NextResponse.json({
        success: true,
        queuedCount,
        totalRecipients: finalMap.size,
        totalQueueLength: existingQueue.length,
      });
    }

    if (action === 'set_config') {
      const prev = readJsonSafe<any>(BOT_CONFIG_PATH, {
        mlModeEnabled: true,
        confidenceThreshold: 0.50,
        passiveLearnEnabled: true,
        billingGroupName: 'bill',
        loginMode: 'qr',
        pairingPhone: '',
        dataSyncMode: 'sync_all',
      });
      const nextDataSyncMode =
        body.dataSyncMode === 'no_copy'
          ? 'no_copy'
          : body.dataSyncMode === 'sync_all'
          ? 'sync_all'
          : prev.dataSyncMode === 'no_copy'
          ? 'no_copy'
          : 'sync_all';
      const next = {
        mlModeEnabled: body.mlModeEnabled !== undefined ? Boolean(body.mlModeEnabled) : prev.mlModeEnabled,
        confidenceThreshold:
          body.confidenceThreshold !== undefined
            ? Math.min(0.95, Math.max(0.50, Number(body.confidenceThreshold)))
            : prev.confidenceThreshold,
        passiveLearnEnabled:
          body.passiveLearnEnabled !== undefined ? Boolean(body.passiveLearnEnabled) : prev.passiveLearnEnabled,
        billingGroupName:
          body.billingGroupName !== undefined ? String(body.billingGroupName).trim() : (prev as any).billingGroupName || 'bill',
        loginMode: body.loginMode === 'pairing' ? 'pairing' : body.loginMode === 'qr' ? 'qr' : prev.loginMode || 'qr',
        pairingPhone: body.pairingPhone !== undefined ? String(body.pairingPhone).trim() : prev.pairingPhone || '',
        dataSyncMode: nextDataSyncMode,
      };
      fs.writeFileSync(BOT_CONFIG_PATH, JSON.stringify(next, null, 2), 'utf-8');
      return NextResponse.json({ success: true, config: next });
    }

    if (action === 'trigger_full_sync') {
      const prev = readJsonSafe<any>(BOT_CONFIG_PATH, {
        mlModeEnabled: true,
        confidenceThreshold: 0.50,
        passiveLearnEnabled: true,
        billingGroupName: 'bill',
        loginMode: 'qr',
        pairingPhone: '',
        dataSyncMode: 'sync_all',
      });
      const nextCfg = { ...prev, dataSyncMode: 'sync_all' };
      fs.writeFileSync(BOT_CONFIG_PATH, JSON.stringify(nextCfg, null, 2), 'utf-8');
      const statePath = path.join(DATA_DIR, 'whatsapp_bot_state.json');
      const botState = readJsonSafe<any>(statePath, {});
      botState.sync_cursor = 0;
      botState.initial_history_synced = false;
      fs.writeFileSync(statePath, JSON.stringify(botState, null, 2), 'utf-8');
      return NextResponse.json({ success: true, dataSyncMode: 'sync_all', resetSyncCursor: true });
    }

    if (action === 'clear_synced_data') {
      const user = getAuthenticatedUser(req);
      if (user.role !== 'developer') {
        return NextResponse.json(
          { error: 'Only Developer Tab users (role=developer) can delete synced WhatsApp data.' },
          { status: 403 },
        );
      }
      await connectToDatabase().catch(() => {});
      const [{ isPostgresEnabled }, { getPgCollection }] = await Promise.all([
        import('@/lib/postgres'),
        import('@/lib/pgModelAdapter'),
      ]);
      const knownPath = path.join(DATA_DIR, 'whatsapp_known_chats.json');
      if (fs.existsSync(knownPath)) fs.unlinkSync(knownPath);
      const statePath = path.join(DATA_DIR, 'whatsapp_bot_state.json');
      const botState = readJsonSafe<any>(statePath, {});
      botState.sync_cursor = 0;
      botState.initial_history_synced = false;
      fs.writeFileSync(statePath, JSON.stringify(botState, null, 2), 'utf-8');
      await WhatsappQaVector.deleteMany({ chatKey: { $ne: 'employee_sandbox_test' } }).catch(() => {});
      if (isPostgresEnabled()) {
        await getPgCollection('whatsapp_chat_profiles').deleteMany({}).catch(() => {});
      }
      const prevCfg = readJsonSafe<any>(BOT_CONFIG_PATH, {});
      fs.writeFileSync(BOT_CONFIG_PATH, JSON.stringify({ ...prevCfg, dataSyncMode: 'no_copy' }, null, 2), 'utf-8');
      return NextResponse.json({ success: true, cleared: true, dataSyncMode: 'no_copy' });
    }

    if (action === 'manual_reply') {
      const chatKey = String(body?.chatKey || '').trim();
      const questionText = String(body?.questionText || '').trim();
      const replyText = String(body?.replyText || '').trim();
      if (!chatKey || !replyText) {
        return NextResponse.json({ error: 'chatKey and replyText are required' }, { status: 400 });
      }
      const existing = readJsonSafe<any[]>(MANUAL_OUTBOX_PATH, []);
      existing.push({ chatKey, questionText, replyText, queuedBy: getAuthenticatedUser(req).username });
      fs.writeFileSync(MANUAL_OUTBOX_PATH, JSON.stringify(existing, null, 2), 'utf-8');
      const cfgNow = readJsonSafe<any>(BOT_CONFIG_PATH, { dataSyncMode: 'sync_all' });
      const noCopyFlag = cfgNow?.dataSyncMode === 'no_copy';
      if (questionText && !noCopyFlag) {
        await connectToDatabase().catch(() => {});
        await learnWhatsappHumanReply({
          chatKey,
          senderName: getAuthenticatedUser(req).username,
          questionText,
          humanReplyText: replyText,
          noCopy: noCopyFlag,
        }).catch(() => {});
      }
      return NextResponse.json({ success: true, queued: true });
    }

    if (action === 'stop') {
      killBotIfRunning();
      fs.writeFileSync(
        QR_STATUS_PATH,
        JSON.stringify({
          status: 'stopped',
          detail: 'WhatsApp bot stopped by employee.',
          updatedAt: new Date().toISOString(),
          events: readJsonSafe<any>(QR_STATUS_PATH, { events: [] }).events || [],
        }),
        'utf-8'
      );
      return NextResponse.json({ success: true, status: 'stopped' });
    }

    if (action === 'start' || action === 'restart_qr') {
      const prevCfg = readJsonSafe<any>(BOT_CONFIG_PATH, {
        mlModeEnabled: true,
        confidenceThreshold: 0.50,
        passiveLearnEnabled: true,
        billingGroupName: 'bill',
        loginMode: 'qr',
        pairingPhone: '',
        dataSyncMode: 'sync_all',
      });
      const nextLoginMode = body?.loginMode === 'pairing' ? 'pairing' : body?.loginMode === 'qr' ? 'qr' : prevCfg.loginMode || 'qr';
      const nextPairingPhone = body?.pairingPhone !== undefined ? String(body.pairingPhone).trim() : prevCfg.pairingPhone || '';
      const nextDataSyncMode =
        body?.dataSyncMode === 'no_copy'
          ? 'no_copy'
          : body?.dataSyncMode === 'sync_all'
          ? 'sync_all'
          : prevCfg.dataSyncMode === 'no_copy'
          ? 'no_copy'
          : 'sync_all';
      fs.writeFileSync(
        BOT_CONFIG_PATH,
        JSON.stringify(
          { ...prevCfg, loginMode: nextLoginMode, pairingPhone: nextPairingPhone, dataSyncMode: nextDataSyncMode },
          null,
          2,
        ),
        'utf-8',
      );

      if (action === 'restart_qr') {
        killBotIfRunning();
        await new Promise((r) => setTimeout(r, 350));
        if (body?.clearSession === true && fs.existsSync(SESSION_DIR)) {
          fs.rmSync(SESSION_DIR, { recursive: true, force: true });
        }
      }

      if (!isAnyBotRunning()) {
        for (const lf of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
          const lockPath = path.join(SESSION_DIR, lf);
          try {
            if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
          } catch {
            // ignore
          }
        }
        fs.writeFileSync(
          QR_STATUS_PATH,
          JSON.stringify({
            status: 'loading',
            detail: nextLoginMode === 'pairing'
              ? `Starting WhatsApp Web session to request Pairing Code for ${nextPairingPhone}...`
              : 'Starting local WhatsApp Web Chromium QR session...',
            loginMode: nextLoginMode,
            pairingCode: '',
            updatedAt: new Date().toISOString(),
            events: readJsonSafe<any>(QR_STATUS_PATH, { events: [] }).events || [],
          }),
          'utf-8'
        );

        const pySpec = resolvePythonCommand();
        const urlPort = req.nextUrl.port && req.nextUrl.port !== '443' && req.nextUrl.port !== '80' ? req.nextUrl.port : '';
        const port = process.env.PORT || urlPort || '3000';
        const logPath = path.join(DATA_DIR, 'whatsapp_bot.log');
        const logFd = fs.openSync(logPath, 'a');
        const child = spawn(pySpec.cmd, [...pySpec.prefixArgs, '-m', 'whatsapp_bot.whatsapp_qr_bot'], {
          cwd: process.cwd(),
          detached: true,
          stdio: ['ignore', logFd, logFd],
          windowsHide: true,
          env: {
            ...process.env,
            WHATSAPP_HEADLESS: process.env.WHATSAPP_HEADLESS || '1',
            WHATSAPP_LOGIN_MODE: nextLoginMode,
            WHATSAPP_PAIRING_PHONE: nextPairingPhone,
            WHATSAPP_DATA_SYNC_MODE: nextDataSyncMode,
            LOCAL_APP_URL: process.env.LOCAL_APP_URL || `http://127.0.0.1:${port}`,
          },
        });
        fs.closeSync(logFd);
        child.unref();
        if (child.pid) {
          fs.writeFileSync(BOT_PID_PATH, String(child.pid), 'utf-8');
        }
      }

      return NextResponse.json({ success: true, status: 'loading' });
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Local WhatsApp QR controller error' },
      { status: 500 }
    );
  }
}
