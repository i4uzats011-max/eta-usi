import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import { isPostgresEnabled } from '@/lib/postgres';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';

export interface WhatsappFullAccessEntry {
  phone10: string;
  normalizedPhone: string;
  displayPhone: string;
  label: string;
  allWhatsappLogins: true;
  noPrivacyRestrictions: true;
  addedBy: string;
  addedAt: string;
}

export interface WhatsappFullAccessRegistryState {
  initialized: boolean;
  updatedAt: string;
  numbers: WhatsappFullAccessEntry[];
  removedDefaults?: string[];
}

export const DEFAULT_VIP_FULL_ACCESS_NUMBERS: ReadonlyArray<{ phone: string; label: string }> = [
  { phone: '8383897299', label: 'VIP Full Access #1' },
  { phone: '8882396146', label: 'VIP Full Access #2' },
  { phone: '9266120876', label: 'VIP Full Access #3' },
  { phone: '8168351462', label: 'VIP Full Access #4' },
  { phone: '9750419526', label: 'Developer / Owner VIP Full Access' },
];

const LOCAL_REGISTRY_PATH = path.join(
  process.cwd(),
  'ml_customs',
  'data',
  'whatsapp_full_access_numbers.json',
);

let cachedRegistry: { loadedAt: number; state: WhatsappFullAccessRegistryState } | null = null;
const CACHE_TTL_MS = 10_000;

export function normalizeWhatsappAccessPhone(raw: unknown): {
  valid: boolean;
  phone10: string;
  normalizedPhone: string;
  displayPhone: string;
} {
  let digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (digits.length < 10 || digits.length > 15) {
    return { valid: false, phone10: '', normalizedPhone: '', displayPhone: '' };
  }
  const phone10 = digits.slice(-10);
  const normalizedPhone =
    digits.length === 10 && /^[6-9]/.test(digits) ? `91${digits}` : digits;
  return {
    valid: true,
    phone10,
    normalizedPhone,
    displayPhone: phone10,
  };
}

function buildDefaultRegistryState(): WhatsappFullAccessRegistryState {
  const nowIso = new Date().toISOString();
  const numbers: WhatsappFullAccessEntry[] = [];
  for (const seed of DEFAULT_VIP_FULL_ACCESS_NUMBERS) {
    const norm = normalizeWhatsappAccessPhone(seed.phone);
    if (!norm.valid) continue;
    numbers.push({
      phone10: norm.phone10,
      normalizedPhone: norm.normalizedPhone,
      displayPhone: norm.displayPhone,
      label: seed.label,
      allWhatsappLogins: true,
      noPrivacyRestrictions: true,
      addedBy: 'system_seed',
      addedAt: nowIso,
    });
  }
  return {
    initialized: true,
    updatedAt: nowIso,
    numbers,
  };
}

function sanitizeRegistryState(raw: any): WhatsappFullAccessRegistryState | null {
  if (!raw || typeof raw !== 'object' || !raw.initialized || !Array.isArray(raw.numbers)) {
    return null;
  }
  const seen = new Set<string>();
  const clean: WhatsappFullAccessEntry[] = [];
  for (const item of raw.numbers) {
    const norm = normalizeWhatsappAccessPhone(item?.phone10 || item?.normalizedPhone || item?.displayPhone || item?.phone);
    if (!norm.valid || seen.has(norm.phone10)) continue;
    seen.add(norm.phone10);
    clean.push({
      phone10: norm.phone10,
      normalizedPhone: norm.normalizedPhone,
      displayPhone: norm.displayPhone,
      label: String(item?.label || '').trim().slice(0, 80) || 'VIP Full Access',
      allWhatsappLogins: true,
      noPrivacyRestrictions: true,
      addedBy: String(item?.addedBy || 'developer').trim() || 'developer',
      addedAt: String(item?.addedAt || raw.updatedAt || new Date().toISOString()),
    });
  }
  const removedSet = new Set<string>(
    Array.isArray(raw.removedDefaults)
      ? raw.removedDefaults.map((x: any) => normalizeWhatsappAccessPhone(x).phone10).filter(Boolean)
      : [],
  );
  // Auto-merge newly added default VIP numbers (e.g. Developer 9750419526) unless explicitly removed by admin
  for (const def of DEFAULT_VIP_FULL_ACCESS_NUMBERS) {
    const n = normalizeWhatsappAccessPhone(def.phone);
    if (!n.valid || seen.has(n.phone10) || removedSet.has(n.phone10)) continue;
    seen.add(n.phone10);
    clean.push({
      phone10: n.phone10,
      normalizedPhone: n.normalizedPhone,
      displayPhone: n.displayPhone,
      label: def.label,
      allWhatsappLogins: true,
      noPrivacyRestrictions: true,
      addedBy: 'system_default',
      addedAt: new Date().toISOString(),
    });
  }
  return {
    initialized: true,
    updatedAt: String(raw.updatedAt || new Date().toISOString()),
    numbers: clean,
    removedDefaults: Array.from(removedSet),
  };
}

function readLocalRegistryMirror(): WhatsappFullAccessRegistryState | null {
  if (process.env.VERCEL === '1') return null;
  try {
    if (!fs.existsSync(LOCAL_REGISTRY_PATH)) return null;
    const raw = JSON.parse(fs.readFileSync(LOCAL_REGISTRY_PATH, 'utf-8'));
    return sanitizeRegistryState(raw);
  } catch {
    return null;
  }
}

function writeLocalRegistryMirror(state: WhatsappFullAccessRegistryState): void {
  if (process.env.VERCEL === '1') return;
  try {
    fs.mkdirSync(path.dirname(LOCAL_REGISTRY_PATH), { recursive: true });
    const tmp = `${LOCAL_REGISTRY_PATH}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmp, LOCAL_REGISTRY_PATH);
  } catch {
    // non-fatal mirror write
  }
}

function isDatabaseReadyForAccessRegistry(): boolean {
  try {
    return isPostgresEnabled() || mongoose.connection?.readyState === 1;
  } catch {
    return false;
  }
}

async function persistRegistryState(state: WhatsappFullAccessRegistryState): Promise<void> {
  writeLocalRegistryMirror(state);
  if (isDatabaseReadyForAccessRegistry()) {
    try {
      const existing = await Promise.race([
        LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' }),
        new Promise<null>((r) => setTimeout(() => r(null), 2500)),
      ]);
      if (existing) {
        const fw: any = existing.featureWeights || (existing.featureWeights = {});
        fw.whatsappFullAccessRegistry = state;
        existing.markModified('featureWeights');
        await existing.save();
      } else {
        await LoadingPlanModelState.create({
          modelKey: 'primary_loading_plan_model',
          featureWeights: { whatsappFullAccessRegistry: state },
        });
      }
    } catch {
      // non-fatal when running offline or in unit tests
    }
  }
  cachedRegistry = { loadedAt: Date.now(), state };
}

export function invalidateWhatsappAccessCache(): void {
  cachedRegistry = null;
}

export async function getWhatsappFullAccessRegistry(forceRefresh = false): Promise<WhatsappFullAccessRegistryState> {
  if (!forceRefresh && cachedRegistry && Date.now() - cachedRegistry.loadedAt < CACHE_TTL_MS) {
    return cachedRegistry.state;
  }

  let dbState: WhatsappFullAccessRegistryState | null = null;
  if (isDatabaseReadyForAccessRegistry()) {
    try {
      const msDoc: any = await Promise.race([
        LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' })
          .select('featureWeights.whatsappFullAccessRegistry')
          .lean(),
        new Promise<null>((r) => setTimeout(() => r(null), 2500)),
      ]);
      dbState = sanitizeRegistryState(msDoc?.featureWeights?.whatsappFullAccessRegistry);
    } catch {
      dbState = null;
    }
  }

  if (dbState) {
    writeLocalRegistryMirror(dbState);
    cachedRegistry = { loadedAt: Date.now(), state: dbState };
    return dbState;
  }

  const localState = readLocalRegistryMirror();
  if (localState) {
    // Backfill DB quietly if DB didn't have it yet
    await persistRegistryState(localState);
    return localState;
  }

  const seeded = buildDefaultRegistryState();
  await persistRegistryState(seeded);
  return seeded;
}

export async function getWhatsappFullAccessNumbers(forceRefresh = false): Promise<WhatsappFullAccessEntry[]> {
  const reg = await getWhatsappFullAccessRegistry(forceRefresh);
  return reg.numbers;
}

export async function addWhatsappFullAccessNumber(params: {
  phone: string;
  label?: string;
  addedBy?: string;
}): Promise<{ ok: boolean; error?: string; entry?: WhatsappFullAccessEntry; numbers: WhatsappFullAccessEntry[]; alreadyExists?: boolean }> {
  const norm = normalizeWhatsappAccessPhone(params.phone);
  if (!norm.valid) {
    return {
      ok: false,
      error: 'Please enter a valid 10 to 15 digit mobile number.',
      numbers: await getWhatsappFullAccessNumbers(),
    };
  }

  const reg = await getWhatsappFullAccessRegistry(true);
  const existingIdx = reg.numbers.findIndex((n) => n.phone10 === norm.phone10);
  const cleanLabel = String(params.label || '').trim().slice(0, 80);

  if (existingIdx >= 0) {
    const prev = reg.numbers[existingIdx];
    const updated: WhatsappFullAccessEntry = {
      ...prev,
      normalizedPhone: norm.normalizedPhone,
      label: cleanLabel || prev.label,
      addedBy: params.addedBy || prev.addedBy,
      addedAt: new Date().toISOString(),
    };
    const nextNumbers = [...reg.numbers];
    nextNumbers[existingIdx] = updated;
    await persistRegistryState({
      initialized: true,
      updatedAt: new Date().toISOString(),
      numbers: nextNumbers,
    });
    return { ok: true, alreadyExists: true, entry: updated, numbers: nextNumbers };
  }

  const entry: WhatsappFullAccessEntry = {
    phone10: norm.phone10,
    normalizedPhone: norm.normalizedPhone,
    displayPhone: norm.displayPhone,
    label: cleanLabel || `VIP Full Access #${reg.numbers.length + 1}`,
    allWhatsappLogins: true,
    noPrivacyRestrictions: true,
    addedBy: String(params.addedBy || 'developer').trim() || 'developer',
    addedAt: new Date().toISOString(),
  };

  const nextRemoved = (reg.removedDefaults || []).filter((p) => p !== norm.phone10);
  const nextNumbers = [...reg.numbers, entry];
  await persistRegistryState({
    initialized: true,
    updatedAt: new Date().toISOString(),
    numbers: nextNumbers,
    removedDefaults: nextRemoved,
  });
  return { ok: true, entry, numbers: nextNumbers };
}

export async function removeWhatsappFullAccessNumber(phone: string): Promise<{
  ok: boolean;
  removed: boolean;
  error?: string;
  numbers: WhatsappFullAccessEntry[];
}> {
  const norm = normalizeWhatsappAccessPhone(phone);
  if (!norm.valid) {
    return {
      ok: false,
      removed: false,
      error: 'Invalid mobile number.',
      numbers: await getWhatsappFullAccessNumbers(),
    };
  }

  const reg = await getWhatsappFullAccessRegistry(true);
  const nextNumbers = reg.numbers.filter((n) => n.phone10 !== norm.phone10);
  const removed = nextNumbers.length !== reg.numbers.length;
  if (removed) {
    const isDefaultNum = DEFAULT_VIP_FULL_ACCESS_NUMBERS.some((d) => normalizeWhatsappAccessPhone(d.phone).phone10 === norm.phone10);
    const nextRemoved = Array.from(new Set([...(reg.removedDefaults || []), ...(isDefaultNum ? [norm.phone10] : [])]));
    await persistRegistryState({
      initialized: true,
      updatedAt: new Date().toISOString(),
      numbers: nextNumbers,
      removedDefaults: nextRemoved,
    });
  }
  return { ok: true, removed, numbers: nextNumbers };
}

export async function isWhatsappFullAccessPhone(
  ...candidates: Array<string | undefined | null>
): Promise<{ isVip: boolean; matchedEntry?: WhatsappFullAccessEntry }> {
  const reg = await getWhatsappFullAccessRegistry();
  if (reg.numbers.length === 0) return { isVip: false };

  const candidatePhone10s = new Set<string>();
  for (const raw of candidates) {
    const s = String(raw || '').trim();
    if (!s) continue;
    const directNorm = normalizeWhatsappAccessPhone(s);
    if (directNorm.valid) {
      candidatePhone10s.add(directNorm.phone10);
    }
    const matches = s.match(/\+?\d[\d\s\-]{8,16}\d/g) || [];
    for (const m of matches) {
      const n = normalizeWhatsappAccessPhone(m);
      if (n.valid) candidatePhone10s.add(n.phone10);
    }
  }

  if (candidatePhone10s.size === 0) return { isVip: false };
  for (const entry of reg.numbers) {
    if (candidatePhone10s.has(entry.phone10)) {
      return { isVip: true, matchedEntry: entry };
    }
  }
  return { isVip: false };
}
