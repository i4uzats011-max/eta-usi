import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { getAuthenticatedUser, isAnyAuthenticated } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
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
const SESSION_DIR = path.join(DATA_DIR, 'whatsapp_session');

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

function killBotIfRunning() {
  try {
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
  });
  const notifQueue = readJsonSafe<any[]>(NOTIFICATION_QUEUE_PATH, []);
  const qrStatus = readJsonSafe(QR_STATUS_PATH, {
    status: 'stopped',
    detail: 'Click Load / Start WhatsApp QR to launch local Chromium session.',
    events: [],
    pendingSilentChats: [],
    updatedAt: null,
    pid: 0,
  });

  let pid = Number(qrStatus.pid || 0);
  if (!pid && fs.existsSync(BOT_PID_PATH)) {
    pid = Number(fs.readFileSync(BOT_PID_PATH, 'utf-8').trim()) || 0;
  }
  const botRunning = isPidRunning(pid);

  let effectiveStatus = qrStatus.status || 'stopped';
  if (!botRunning && (effectiveStatus === 'connected' || effectiveStatus === 'qr_ready' || effectiveStatus === 'loading')) {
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
    updatedAt: qrStatus.updatedAt || null,
    botRunning,
    mlModeEnabled: Boolean(cfg.mlModeEnabled),
    confidenceThreshold: Number(cfg.confidenceThreshold ?? 0.50),
    passiveLearnEnabled: Boolean(cfg.passiveLearnEnabled ?? true),
    billingGroupName: String((cfg as any).billingGroupName ?? 'bill'),
    antiLeakFirewallAlwaysOn: true,
    antiBanHumanBehaviorActive: true,
    pendingNotificationCount: Array.isArray(notifQueue) ? notifQueue.length : 0,
    qrImageDataUrl,
    events: Array.isArray(qrStatus.events) ? qrStatus.events : [],
    pendingSilentChats: Array.isArray(qrStatus.pendingSilentChats) ? qrStatus.pendingSilentChats : [],
    totalVectors,
    humanLearnedCount,
    recentVectors,
    syncedChats,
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

    if (action === 'set_config') {
      const prev = readJsonSafe(BOT_CONFIG_PATH, {
        mlModeEnabled: true,
        confidenceThreshold: 0.50,
        passiveLearnEnabled: true,
        billingGroupName: 'bill',
      });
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
      };
      fs.writeFileSync(BOT_CONFIG_PATH, JSON.stringify(next, null, 2), 'utf-8');
      return NextResponse.json({ success: true, config: next });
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
      if (questionText) {
        await connectToDatabase().catch(() => {});
        await learnWhatsappHumanReply({
          chatKey,
          senderName: getAuthenticatedUser(req).username,
          questionText,
          humanReplyText: replyText,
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
      if (action === 'restart_qr') {
        killBotIfRunning();
        if (body?.clearSession === true && fs.existsSync(SESSION_DIR)) {
          fs.rmSync(SESSION_DIR, { recursive: true, force: true });
        }
      }

      const existingPid = fs.existsSync(BOT_PID_PATH)
        ? Number(fs.readFileSync(BOT_PID_PATH, 'utf-8').trim())
        : 0;

      if (!isPidRunning(existingPid)) {
        fs.writeFileSync(
          QR_STATUS_PATH,
          JSON.stringify({
            status: 'loading',
            detail: 'Starting local WhatsApp Web Chromium session...',
            updatedAt: new Date().toISOString(),
            events: readJsonSafe<any>(QR_STATUS_PATH, { events: [] }).events || [],
          }),
          'utf-8'
        );

        const pySpec = resolvePythonCommand();
        const port = req.nextUrl.port || '3099';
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
