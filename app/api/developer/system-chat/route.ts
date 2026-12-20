import fs from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { isAdminAuthenticated, isDeveloperAuthenticated } from '@/lib/auth';
import { executeDualAiCompletion } from '@/lib/dualAiService';
import {
  evaluateKvm4ResourcePolicy,
  readAutonomousApprovalProposals,
  readReasoningTrailsAndDistillationSnapshot,
} from '@/lib/adaptiveMoeDistillationEngine';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const DATA_DIR = path.join(process.cwd(), 'ml_customs', 'data');
const CHAT_HISTORY_PATH = path.join(DATA_DIR, 'developer_system_chat_history.json');
const DEV_INSTRUCTIONS_PATH = path.join(DATA_DIR, 'developer_chat_instructions.json');

interface DevChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  modelUsed?: string;
  savedInstruction?: boolean;
  ts: string;
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
  } catch {
    return fallback;
  }
}

function writeJsonSafe(filePath: string, payload: unknown): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf-8');
  } catch {
    // non-fatal
  }
}

function buildLiveSystemSnapshot() {
  const kvm4 = evaluateKvm4ResourcePolicy();
  const masterState = readJsonSafe<any>(path.join(DATA_DIR, 'master_recursive_ml_state.json'), null);
  const autoLoop = readJsonSafe<any>(path.join(DATA_DIR, 'vps_autonomous_loop_status.json'), null);
  const backupState = readJsonSafe<any>(path.join(DATA_DIR, 'supabase_backup_status.json'), null);
  const botStatus = readJsonSafe<any>(path.join(DATA_DIR, 'whatsapp_qr_status.json'), null);
  const pytorchStatus = readJsonSafe<any>(path.join(DATA_DIR, 'pytorch_training_status.json'), null);
  const reasoningSnap = readReasoningTrailsAndDistillationSnapshot();
  const proposals = readAutonomousApprovalProposals();
  const instructions = readJsonSafe<Array<{ id: string; text: string; ts: string }>>(DEV_INSTRUCTIONS_PATH, []);

  return {
    kvm4,
    masterState: masterState
      ? {
          status: masterState.status,
          metaDepth: masterState.metaDepth,
          overfitRisk: masterState.antiOverfit?.overfitRisk,
          clampedConfidenceThreshold: masterState.antiOverfit?.clampedConfidenceThreshold,
          modules: (masterState.modules || []).map((m: any) => ({
            id: m.moduleId,
            status: m.status,
            nestedLayers: m.nestedLearning?.nestedLayers?.length || 0,
          })),
          completedAt: masterState.completedAt,
        }
      : null,
    autonomousLoop: autoLoop
      ? { status: autoLoop.status, mode: autoLoop.mode, istTime: autoLoop.istTime, completedAt: autoLoop.completedAt }
      : null,
    supabaseBackup: backupState
      ? {
          status: backupState.status,
          tablesSynced: `${backupState.tablesSucceeded ?? 0}/${backupState.tablesTotal ?? 0}`,
          rowsSynced: backupState.totalRowsSynced ?? 0,
          completedAt: backupState.completedAt,
        }
      : null,
    whatsappBot: botStatus ? { status: botStatus.status, updatedAt: botStatus.updatedAt } : null,
    pytorchTrainer: pytorchStatus,
    distillation: reasoningSnap.distillation,
    rewards: reasoningSnap.rewards,
    recentTrailsCount: reasoningSnap.recentTrails.length,
    pendingProposals: proposals.filter((p) => p.status === 'PENDING'),
    savedInstructions: instructions.slice(-20),
  };
}

export async function GET(req: NextRequest) {
  if (!isDeveloperAuthenticated(req) && !isAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Developer authentication required' }, { status: 401 });
  }
  const history = readJsonSafe<DevChatMessage[]>(CHAT_HISTORY_PATH, []);
  const snapshot = buildLiveSystemSnapshot();
  return NextResponse.json({
    success: true,
    messages: history.slice(-60),
    instructions: snapshot.savedInstructions,
    snapshot,
  });
}

export async function POST(req: NextRequest) {
  if (!isDeveloperAuthenticated(req) && !isAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Developer authentication required' }, { status: 401 });
  }

  try {
    const body = await req.json();
    if (body?.action === 'clear') {
      writeJsonSafe(CHAT_HISTORY_PATH, []);
      return NextResponse.json({ success: true, cleared: true });
    }

    const message = String(body?.message || '').trim();
    if (!message) {
      return NextResponse.json({ error: 'Message is required' }, { status: 400 });
    }

    const explicitInstruction =
      Boolean(body?.saveAsInstruction) ||
      /^(?:remember|instruction|rule|नियम|याद\s*रखो|इंस्ट्रक्शन)\s*[:\-]/i.test(message);

    const instructions = readJsonSafe<Array<{ id: string; text: string; ts: string }>>(DEV_INSTRUCTIONS_PATH, []);
    if (explicitInstruction) {
      instructions.push({
        id: `ins_${Date.now()}`,
        text: message.slice(0, 400),
        ts: new Date().toISOString(),
      });
      writeJsonSafe(DEV_INSTRUCTIONS_PATH, instructions.slice(-50));
    }

    const history = readJsonSafe<DevChatMessage[]>(CHAT_HISTORY_PATH, []);
    const userMsg: DevChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: message,
      savedInstruction: explicitInstruction,
      ts: new Date().toISOString(),
    };

    const snapshot = buildLiveSystemSnapshot();
    const recentConvo = history
      .slice(-8)
      .map((m) => `${m.role === 'user' ? 'Developer' : 'System AI'}: ${m.content.slice(0, 280)}`)
      .join('\n');

    const systemPrompt = [
      'You are the Autonomous System AI Controller inside the Cargo Logistics Developer Dashboard (running 24/7 on Hostinger KVM 4 VPS).',
      'Be 100% factual, concise, and honest using ONLY the live telemetry below. Reply in the same language the developer uses (Hindi, Hinglish, or English).',
      'Core Architecture Facts: Next.js/TypeScript + PostgreSQL + Local Redis + Ollama (gemma4:e4b, llama3.1:8b, nomic-embed-text) + Python WhatsApp QR Bot (Playwright/scikit-learn/SQLite). Heavy ML (Master Recursive Controller, 3-Timescale Nested Learning, O(1) Loop Transformation, Model Distillation + Golden Eval Auto-Rollback) runs strictly 12:00 AM - 7:00 AM IST via VPS cron.',
      'If the developer asks to add a new external model, API, or architecture change, remind them they can approve proposals directly in the AI Usage Pivot -> Approval Queue.',
      `LIVE TELEMETRY JSON:\n${JSON.stringify(snapshot, null, 2).slice(0, 3200)}`,
    ].join('\n\n');

    const userPrompt = recentConvo
      ? `Recent Developer Chat:\n${recentConvo}\n\nLatest Developer Message:\n${message}`
      : message;

    let replyText = '';
    let modelUsed = 'system_telemetry_direct';
    try {
      const aiRes = await executeDualAiCompletion({
        systemPrompt,
        userPrompt,
        actionContext: 'developer_system_chat',
        temperature: 0.25,
        maxTokens: 700,
        preferLocal: true,
      });
      replyText = String(aiRes.text || '').trim();
      modelUsed = String(aiRes.provider || 'ollama');
    } catch {
      replyText = [
        `लाइव KVM 4 स्टेटस: **${snapshot.kvm4.mode}** (CPU ${snapshot.kvm4.cpuLoadPct}%, RAM ${snapshot.kvm4.usedRamGb}/${snapshot.kvm4.totalRamGb} GB).`,
        snapshot.masterState
          ? `Central Master Recursive Controller: **${snapshot.masterState.status}** (Overfit Risk: ${snapshot.masterState.overfitRisk}, ${snapshot.masterState.modules.length} ML मॉड्यूल).`
          : 'Master Recursive Controller: सक्रिय।',
        snapshot.supabaseBackup
          ? `Supabase 12AM बैकअप: **${snapshot.supabaseBackup.status}** (${snapshot.supabaseBackup.tablesSynced} टेबल्स, ${snapshot.supabaseBackup.rowsSynced} रोज़).`
          : '',
        `पेंडिंग अप्रूवल रिक्वेस्ट: **${snapshot.pendingProposals.length}** | WhatsApp बॉट: **${snapshot.whatsappBot?.status || 'active'}**.`,
        explicitInstruction ? '✅ आपका निर्देश परमानेंट सिस्टम इंस्ट्रक्शंस में सेव कर दिया गया है।' : '',
      ]
        .filter(Boolean)
        .join('\n');
    }

    const assistantMsg: DevChatMessage = {
      id: `a_${Date.now() + 1}`,
      role: 'assistant',
      content: replyText,
      modelUsed,
      ts: new Date().toISOString(),
    };

    const nextHistory = [...history, userMsg, assistantMsg].slice(-100);
    writeJsonSafe(CHAT_HISTORY_PATH, nextHistory);

    return NextResponse.json({
      success: true,
      userMessage: userMsg,
      assistantMessage: assistantMsg,
      instructions: snapshot.savedInstructions,
      snapshot,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Developer chat failed' }, { status: 500 });
  }
}
