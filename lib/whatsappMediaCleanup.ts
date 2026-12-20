import fs from 'fs';
import path from 'path';

const DEFAULT_DATA_DIR = path.join(process.cwd(), 'ml_customs', 'data');
const MEDIA_EXT_RE = /\.(pdf|png|jpe?g|webp|gif|docx?|xlsx?|csv|txt)$/i;
const PROTECTED_QR_FILES = new Set(['whatsapp_qr_latest.png', 'whatsapp_qr_latest.png.tmp']);

function safeReadJson<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
  } catch {
    return fallback;
  }
}

function removeMediaFilesUnderDir(
  dirPath: string,
  shouldDeleteEntry: (fullPath: string, fileName: string) => boolean,
  removeEmptyDirs = true,
): number {
  if (!fs.existsSync(dirPath)) return 0;
  let count = 0;
  for (const name of fs.readdirSync(dirPath)) {
    const full = path.join(dirPath, name);
    try {
      const stat = fs.statSync(full);
      if (stat.isDirectory()) {
        count += removeMediaFilesUnderDir(full, shouldDeleteEntry, removeEmptyDirs);
        if (removeEmptyDirs && fs.readdirSync(full).length === 0) {
          fs.rmdirSync(full);
        }
      } else if (shouldDeleteEntry(full, name)) {
        fs.unlinkSync(full);
        count++;
      }
    } catch {
      // ignore locked/race files
    }
  }
  return count;
}

export function countWhatsappDiskMedia(dataDir = DEFAULT_DATA_DIR): number {
  let count = 0;
  for (const sub of ['whatsapp_media', 'whatsapp_downloads']) {
    const dir = path.join(dataDir, sub);
    if (!fs.existsSync(dir)) continue;
    const walk = (d: string) => {
      for (const name of fs.readdirSync(d)) {
        const full = path.join(d, name);
        try {
          const st = fs.statSync(full);
          if (st.isDirectory()) walk(full);
          else if (MEDIA_EXT_RE.test(name)) count++;
        } catch {
          // ignore
        }
      }
    };
    walk(dir);
  }
  return count;
}

/**
 * Deletes cached chats, bot state, status event caches, and any stored images/documents
 * belonging to the deleted WhatsApp account or all accounts (`rawTarget === '__ALL__'`).
 * Always preserves active WhatsApp Web session/auth and live QR image.
 */
export function purgeWhatsappDiskMediaAndCaches(params: {
  rawTarget: string;
  deletedChatKeys?: string[];
  dataDir?: string;
}): { deletedKnownChats: number; deletedMediaFiles: number; clearedCacheEntries: number } {
  const dataDir = params.dataDir || DEFAULT_DATA_DIR;
  const rawTarget = String(params.rawTarget || '').trim();
  const targetDigits = rawTarget.replace(/\D/g, '');
  const targetLast10 = targetDigits.slice(-10);
  const chatKeySet = new Set((params.deletedChatKeys || []).map((k) => String(k).trim()).filter(Boolean));
  const isAll = rawTarget === '__ALL__';
  const isUntagged = rawTarget === 'untagged_legacy';

  const matchesOwner = (rawOwner?: string): boolean => {
    if (isAll) return true;
    const own = String(rawOwner || '').replace(/\D/g, '');
    if (isUntagged) return !own;
    if (!targetDigits || !own) return false;
    return own === targetDigits || (targetLast10.length >= 10 && own.slice(-10) === targetLast10);
  };

  let deletedKnownChats = 0;
  const knownPath = path.join(dataDir, 'whatsapp_known_chats.json');
  try {
    const known = safeReadJson<any[]>(knownPath, []);
    if (Array.isArray(known) && known.length > 0) {
      const remaining = isAll ? [] : known.filter((item) => !matchesOwner(item?.accountOwnerPhone));
      deletedKnownChats = known.length - remaining.length;
      if (isAll) {
        if (fs.existsSync(knownPath)) fs.unlinkSync(knownPath);
      } else if (deletedKnownChats > 0) {
        fs.writeFileSync(knownPath, JSON.stringify(remaining, null, 2), 'utf-8');
      }
    }
  } catch {
    // non-fatal
  }

  let deletedMediaFiles = 0;
  for (const sub of ['whatsapp_media', 'whatsapp_downloads']) {
    const dir = path.join(dataDir, sub);
    deletedMediaFiles += removeMediaFilesUnderDir(dir, (fullPath, fileName) => {
      if (PROTECTED_QR_FILES.has(fileName)) return false;
      if (isAll) return true;
      const norm = fullPath.replace(/\\/g, '/');
      if (targetDigits && (norm.includes(`/${targetDigits}/`) || (targetLast10.length >= 10 && norm.includes(`/${targetLast10}/`)))) {
        return true;
      }
      return Array.from(chatKeySet).some((ck) => ck.length >= 4 && norm.includes(ck));
    });
  }

  if (isAll && fs.existsSync(dataDir)) {
    for (const fileName of fs.readdirSync(dataDir)) {
      if (PROTECTED_QR_FILES.has(fileName) || !MEDIA_EXT_RE.test(fileName)) continue;
      const full = path.join(dataDir, fileName);
      try {
        if (fs.statSync(full).isFile()) {
          fs.unlinkSync(full);
          deletedMediaFiles++;
        }
      } catch {
        // ignore
      }
    }
  }

  let clearedCacheEntries = 0;
  const statePath = path.join(dataDir, 'whatsapp_bot_state.json');
  const botState = safeReadJson<Record<string, any>>(statePath, {});
  if (botState && typeof botState === 'object' && Object.keys(botState).length > 0) {
    let changed = false;
    if (isAll) {
      clearedCacheEntries += Object.keys(botState.pending_human || {}).length;
      botState.pending_human = {};
      botState.replied_sigs = {};
      botState.resolved_chat_phones = {};
      botState.bot_sent_out_sigs = {};
      botState.sync_cursor = 0;
      botState.sync_total_scan = 0;
      botState.initial_history_synced = false;
      delete botState.account_owner_phone;
      delete botState.account_owner_name;
      delete botState.connected_at;
      changed = true;
      try {
        fs.mkdirSync(dataDir, { recursive: true });
        fs.writeFileSync(path.join(dataDir, '.clear_sqlite_wa_history'), new Date().toISOString(), 'utf-8');
      } catch {
        // non-fatal marker write
      }
    } else if (botState.pending_human && typeof botState.pending_human === 'object') {
      for (const k of Object.keys(botState.pending_human)) {
        if (chatKeySet.has(k)) {
          delete botState.pending_human[k];
          clearedCacheEntries++;
          changed = true;
        }
      }
    }
    if (changed) {
      try {
        fs.writeFileSync(statePath, JSON.stringify(botState, null, 2), 'utf-8');
      } catch {
        // ignore
      }
    }
  }

  const statusPath = path.join(dataDir, 'whatsapp_qr_status.json');
  const qrStatus = safeReadJson<Record<string, any>>(statusPath, {});
  if (qrStatus && typeof qrStatus === 'object') {
    let statusChanged = false;
    if (Array.isArray(qrStatus.events) && (isAll || chatKeySet.size > 0)) {
      const prevLen = qrStatus.events.length;
      qrStatus.events = isAll ? [] : qrStatus.events.filter((ev: any) => !chatKeySet.has(String(ev?.chat || '').trim()));
      const diff = prevLen - qrStatus.events.length;
      if (diff > 0) {
        clearedCacheEntries += diff;
        statusChanged = true;
      }
    }
    if (Array.isArray(qrStatus.pendingSilentChats) && (isAll || chatKeySet.size > 0)) {
      const prevLen = qrStatus.pendingSilentChats.length;
      qrStatus.pendingSilentChats = isAll
        ? []
        : qrStatus.pendingSilentChats.filter((s: any) => !chatKeySet.has(String(s?.chatKey || '').trim()));
      const diff = prevLen - qrStatus.pendingSilentChats.length;
      if (diff > 0) {
        clearedCacheEntries += diff;
        statusChanged = true;
      }
    }
    if (statusChanged) {
      try {
        fs.writeFileSync(statusPath, JSON.stringify(qrStatus, null, 2), 'utf-8');
      } catch {
        // ignore
      }
    }
  }

  return { deletedKnownChats, deletedMediaFiles, clearedCacheEntries };
}
