import { NextRequest, NextResponse } from 'next/server';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import axios from 'axios';
import { getAuthenticatedUser, isAnyAuthenticated, isDeveloperAuthenticated } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import { MlMetaOrchestratorState } from '@/lib/mlMetaOrchestrator';
import { runNightlySelfHealingCycle } from '@/lib/nightlySelfHealingMlModel';

export const dynamic = 'force-dynamic';
export const maxDuration = 45;

function requireDeveloper(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return { ok: false as const, res: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  }
  if (!isDeveloperAuthenticated(req)) {
    return {
      ok: false as const,
      res: NextResponse.json({ error: 'Developer Tab access strictly required.' }, { status: 403 }),
    };
  }
  return { ok: true as const, user: getAuthenticatedUser(req) };
}

function readRecentGitCommits(limit = 25) {
  try {
    const raw = execFileSync(
      'git',
      ['log', `-n`, String(limit), '--date=iso-strict', '--pretty=format:%h||%ad||%an||%s', '--shortstat'],
      { cwd: process.cwd(), encoding: 'utf-8', timeout: 4000 },
    );
    const lines = raw.split(/\r?\n/);
    const commits: Array<{
      hash: string;
      date: string;
      author: string;
      summary: string;
      stats: string;
      category: string;
    }> = [];
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i].trim();
      if (!ln || !ln.includes('||')) continue;
      const [hash, date, author, summary] = ln.split('||');
      let stats = '';
      for (let j = i + 1; j < Math.min(i + 3, lines.length); j++) {
        if (/file[s]? changed/i.test(lines[j])) {
          stats = lines[j].trim();
          break;
        }
      }
      const low = String(summary || '').toLowerCase();
      const category = low.includes('nightly') || low.includes('self-heal')
        ? 'Self-Healing ML'
        : low.includes('whatsapp') || low.includes('vip') || low.includes('image')
        ? 'WhatsApp & ML'
        : low.includes('vercel') || low.includes('proxy') || low.includes('deploy')
        ? 'Proxy & Deploy'
        : low.includes('gemma') || low.includes('ollama') || low.includes('llama')
        ? 'AI Models'
        : 'Optimization / Fix';
      commits.push({
        hash: String(hash || ''),
        date: String(date || ''),
        author: String(author || ''),
        summary: String(summary || ''),
        stats,
        category,
      });
    }
    return commits;
  } catch {
    return [];
  }
}

async function readOllamaRuntimeInfo() {
  const baseUrl = (process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').trim().replace(/\/$/, '');
  let reachable = false;
  let models: Array<{ name: string; sizeGb: string; modifiedAt: string }> = [];
  if (baseUrl && process.env.OLLAMA_ENABLED !== 'false') {
    try {
      const resp = await axios.get(`${baseUrl}/api/tags`, { timeout: 1500 });
      reachable = resp.status >= 200 && resp.status < 300;
      if (Array.isArray(resp.data?.models)) {
        models = resp.data.models.map((m: any) => ({
          name: String(m?.name || ''),
          sizeGb: m?.size ? `${(Number(m.size) / (1024 ** 3)).toFixed(2)} GB` : '-',
          modifiedAt: String(m?.modified_at || ''),
        }));
      }
    } catch {
      reachable = false;
    }
  }
  let pullLogTail = '';
  try {
    const pullLogPath = path.join(process.cwd(), 'ml_customs', 'data', 'ollama_pull.log');
    if (fs.existsSync(pullLogPath)) {
      pullLogTail = fs.readFileSync(pullLogPath, 'utf-8').split(/\r?\n/).slice(-18).join('\n');
    }
  } catch {
    pullLogTail = '';
  }
  return { reachable, models, pullLogTail };
}

export async function GET(req: NextRequest) {
  const auth = requireDeveloper(req);
  if (!auth.ok) return auth.res;

  await connectToDatabase().catch(() => null);

  const [lpState, hubDoc, ollamaInfo] = await Promise.all([
    LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' })
      .select('featureWeights updatedAt')
      .lean()
      .catch(() => null),
    MlMetaOrchestratorState.findOne({ hubKey: 'master_ml_orchestrator_v1' })
      .select('registeredModels lastNightlySyncAt updatedAt')
      .lean()
      .catch(() => null),
    readOllamaRuntimeInfo(),
  ]);

  const fw: any = (lpState as any)?.featureWeights || {};
  const selfHealState = fw.nightlySelfHealingMlState || null;
  const imageMlState = fw.whatsappImageMlState || null;
  const registeredModels: any[] = Array.isArray((hubDoc as any)?.registeredModels)
    ? (hubDoc as any).registeredModels
    : [];
  const centralSelfHealEntry = registeredModels.find((m) => m?.modelId === 'nightly_self_healing_ml') || null;

  const commits = readRecentGitCommits(25);

  return NextResponse.json({
    success: true,
    schedule: 'Daily 2:00 AM IST (20:30 UTC) · Test-Gated Auto-Repair & VPS Rollback Guard',
    selfHealingState: selfHealState,
    centralSelfHealEntry,
    lastCentralMlSyncAt: (hubDoc as any)?.lastNightlySyncAt || (hubDoc as any)?.updatedAt || null,
    imageMlState,
    ollamaInfo,
    commits,
  });
}

export async function POST(req: NextRequest) {
  const auth = requireDeveloper(req);
  if (!auth.ok) return auth.res;

  const body = await req.json().catch(() => ({}));
  const action = String(body?.action || 'run_audit');
  if (action === 'run_audit') {
    const report = await runNightlySelfHealingCycle({
      triggerSource: `developer_manual_audit:${auth.user?.username || 'dev'}`,
      applyPatches: false,
      dryRun: false,
    });
    return NextResponse.json({ success: true, report });
  }
  return NextResponse.json({ error: 'Unsupported action' }, { status: 400 });
}
