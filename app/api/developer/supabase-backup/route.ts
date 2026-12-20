import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { getAuthenticatedUser, isDeveloperAuthenticated } from '@/lib/auth';

async function isAuthorizedDeveloperOrAdmin(req: NextRequest): Promise<boolean> {
  if (await isDeveloperAuthenticated(req)) return true;
  const user = getAuthenticatedUser(req);
  return Boolean(user && (user.role === 'admin' || user.role === 'developer' || user.adminAccessGranted));
}

export const dynamic = 'force-dynamic';

const STATUS_PATH = path.join(process.cwd(), 'ml_customs', 'data', 'supabase_backup_status.json');
const LOG_PATH = path.join(process.cwd(), 'ml_customs', 'data', 'supabase_backup.log');

function getNextMidnightIstInfo(): { nextRunIst: string; hoursRemaining: number } {
  const nowUtc = Date.now();
  const istOffsetMs = 5.5 * 3600 * 1000;
  const nowIst = new Date(nowUtc + istOffsetMs);
  const nextMidnightIst = new Date(
    Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth(), nowIst.getUTCDate() + 1, 0, 0, 0),
  );
  const nextUtcMs = nextMidnightIst.getTime() - istOffsetMs;
  const hoursRemaining = Math.max(0, Number(((nextUtcMs - nowUtc) / 3600000).toFixed(1)));
  const nextRunIst = nextMidnightIst.toISOString().replace('T', ' ').slice(0, 16) + ' IST';
  return { nextRunIst, hoursRemaining };
}

function readBackupStatus() {
  const { nextRunIst, hoursRemaining } = getNextMidnightIstInfo();
  const defaults = {
    configured: Boolean(process.env.SUPABASE_BACKUP_URL),
    scheduleCronUtc: '30 18 * * *',
    scheduleDisplayIst: '12:00 AM IST (Midnight Daily)',
    nextRunIst,
    hoursRemaining,
    status: 'NEVER_RUN',
    is100Percent: false,
    completionPercent: 0,
    lastTrigger: '',
    startedAt: null,
    startedAtIst: null,
    completedAt: null,
    completedAtIst: null,
    durationMs: 0,
    totalTables: 0,
    completedTables: 0,
    failedTables: 0,
    totalSourceRows: 0,
    totalSyncedRows: 0,
    totalVerifiedDestRows: 0,
    errorMessage: '',
    tables: [],
    history: [],
  };
  try {
    if (!fs.existsSync(STATUS_PATH)) return defaults;
    const raw = JSON.parse(fs.readFileSync(STATUS_PATH, 'utf8'));
    if (!raw || typeof raw !== 'object') return defaults;
    return {
      ...defaults,
      ...raw,
      configured: Boolean(process.env.SUPABASE_BACKUP_URL),
      nextRunIst,
      hoursRemaining,
    };
  } catch {
    return defaults;
  }
}

export async function GET(req: NextRequest) {
  if (!(await isAuthorizedDeveloperOrAdmin(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const data = readBackupStatus();
  let tailLog = '';
  try {
    if (fs.existsSync(LOG_PATH)) {
      const lines = fs.readFileSync(LOG_PATH, 'utf8').split(/\r?\n/).filter(Boolean);
      tailLog = lines.slice(-20).join('\n');
    }
  } catch {
    // non-fatal
  }
  return NextResponse.json({ success: true, ...data, tailLog });
}

export async function POST(req: NextRequest) {
  if (!(await isAuthorizedDeveloperOrAdmin(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (process.env.VERCEL === '1') {
    return NextResponse.json({ error: 'Supabase backup runner executes on Hostinger VPS only.' }, { status: 400 });
  }
  const current = readBackupStatus();
  if (
    current.status === 'RUNNING' &&
    current.startedAt &&
    Date.now() - new Date(current.startedAt).getTime() < 15 * 60 * 1000
  ) {
    return NextResponse.json({ success: true, alreadyRunning: true, status: current });
  }

  try {
    const scriptPath = path.join(process.cwd(), 'scripts', 'backup_postgres_to_supabase.js');
    fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
    const outFd = fs.openSync(LOG_PATH, 'a');
    const child = spawn(process.execPath, [scriptPath, '--trigger=developer_manual'], {
      cwd: process.cwd(),
      detached: true,
      stdio: ['ignore', outFd, outFd],
      env: process.env,
    });
    child.unref();
    return NextResponse.json({
      success: true,
      started: true,
      pid: child.pid,
      message: 'Supabase backup started in background. Refreshing live progress...',
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to start Supabase backup' }, { status: 500 });
  }
}
