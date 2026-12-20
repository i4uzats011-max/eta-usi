import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { getAuthenticatedUser, isAnyAuthenticated } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import { isPostgresEnabled } from '@/lib/postgres';
import { getPgCollection } from '@/lib/pgModelAdapter';
import WhatsappQaVector from '@/models/WhatsappQaVector';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const DATA_DIR = path.join(process.cwd(), 'ml_customs', 'data');
const MEDIA_DIR = path.join(DATA_DIR, 'whatsapp_media');
const MEDIA_INDEX_PATH = path.join(DATA_DIR, 'whatsapp_media_index.json');
const QR_STATUS_PATH = path.join(DATA_DIR, 'whatsapp_qr_status.json');
const KNOWN_CHATS_PATH = path.join(DATA_DIR, 'whatsapp_known_chats.json');
const BOT_CONFIG_PATH = path.join(DATA_DIR, 'whatsapp_bot_config.json');
const MEDIA_RESCAN_FLAG_PATH = path.join(DATA_DIR, 'whatsapp_media_rescan.flag');

export type SavedMediaKind = 'image' | 'pdf' | 'excel' | 'text' | 'word' | 'audio' | 'video' | 'document';

interface SavedMediaItem {
  id: string;
  chatKey: string;
  senderPhone?: string;
  kind: SavedMediaKind;
  fileName: string;
  originalName: string;
  mimeType: string;
  fileSizeBytes?: number;
  direction?: 'in' | 'out';
  caption?: string;
  extractedSummary?: string;
  createdAt: string;
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
  } catch {
    return fallback;
  }
}

function inferKindFromFileName(fileName: string): SavedMediaKind {
  const ext = path.extname(fileName).toLowerCase();
  if (['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.heic'].includes(ext)) return 'image';
  if (ext === '.pdf') return 'pdf';
  if (['.xlsx', '.xls', '.csv', '.ods'].includes(ext)) return 'excel';
  if (['.txt', '.log', '.md', '.json', '.xml', '.rtf'].includes(ext)) return 'text';
  if (['.docx', '.doc'].includes(ext)) return 'word';
  if (['.ogg', '.opus', '.mp3', '.wav', '.m4a', '.aac', '.amr', '.webm'].includes(ext)) return 'audio';
  if (['.mp4', '.mov', '.mkv'].includes(ext)) return 'video';
  return 'document';
}

function inferMimeFromFileName(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.bmp') return 'image/bmp';
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (ext === '.xls') return 'application/vnd.ms-excel';
  if (ext === '.csv') return 'text/csv; charset=utf-8';
  if (ext === '.txt' || ext === '.log' || ext === '.md') return 'text/plain; charset=utf-8';
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.xml') return 'application/xml; charset=utf-8';
  if (ext === '.docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (ext === '.doc') return 'application/msword';
  if (ext === '.ogg' || ext === '.opus') return 'audio/ogg';
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.m4a') return 'audio/mp4';
  if (ext === '.aac') return 'audio/aac';
  if (ext === '.webm') return 'audio/webm';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.zip') return 'application/zip';
  return 'application/octet-stream';
}

function loadUnifiedMediaIndex(): SavedMediaItem[] {
  const indexed = readJsonSafe<SavedMediaItem[]>(MEDIA_INDEX_PATH, []);
  const byFile = new Map<string, SavedMediaItem>();

  for (const item of indexed) {
    if (!item || !item.fileName) continue;
    const safe = path.basename(item.fileName);
    const full = path.join(MEDIA_DIR, safe);
    if (!fs.existsSync(full)) continue;
    let size = Number(item.fileSizeBytes || 0);
    if (!size) {
      try {
        size = fs.statSync(full).size;
      } catch {
        size = 0;
      }
    }
    byFile.set(safe, {
      ...item,
      fileName: safe,
      kind: item.kind || inferKindFromFileName(safe),
      mimeType: item.mimeType || inferMimeFromFileName(safe),
      fileSizeBytes: size,
    });
  }

  // Fallback disk scan: ensures EVERY file saved in ml_customs/data/whatsapp_media/ is always visible & downloadable
  try {
    if (fs.existsSync(MEDIA_DIR)) {
      const files = fs.readdirSync(MEDIA_DIR);
      for (const f of files) {
        if (!f || f.startsWith('.') || f.endsWith('.tmp')) continue;
        if (byFile.has(f)) continue;
        const full = path.join(MEDIA_DIR, f);
        const st = fs.statSync(full);
        if (!st.isFile()) continue;
        const parts = f.split('_');
        const inferredChat = parts.length >= 3 ? parts.slice(1, -1).join(' ').slice(0, 32) : 'WhatsApp Chat';
        byFile.set(f, {
          id: `disk_${f}`,
          chatKey: inferredChat || 'WhatsApp Chat',
          senderPhone: '',
          kind: inferKindFromFileName(f),
          fileName: f,
          originalName: f,
          mimeType: inferMimeFromFileName(f),
          fileSizeBytes: st.size,
          caption: '',
          extractedSummary: '',
          createdAt: st.mtime.toISOString(),
        });
      }
    }
  } catch {
    // non-fatal disk scan
  }

  return Array.from(byFile.values()).sort((a, b) =>
    String(a.createdAt || '').localeCompare(String(b.createdAt || '')),
  );
}

function attachMediaUrls(m: SavedMediaItem) {
  return {
    ...m,
    previewUrl: `/api/local/whatsapp-media?file=${encodeURIComponent(m.fileName)}`,
    downloadUrl: `/api/local/whatsapp-media?file=${encodeURIComponent(m.fileName)}&download=1`,
    textPreviewUrl:
      m.kind === 'text' || m.fileName.toLowerCase().endsWith('.csv')
        ? `/api/local/whatsapp-media?file=${encodeURIComponent(m.fileName)}&previewText=1`
        : undefined,
  };
}

function last10(phone?: string): string {
  const d = String(phone || '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : d;
}

export async function POST(request: NextRequest) {
  const user = await getAuthenticatedUser(request);
  if (!user || !isAnyAuthenticated(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const body = await request.json().catch(() => ({}));
    const action = String(body?.action || '').trim();
    if (action === 'rescan_all_media') {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const prevCfg = readJsonSafe<Record<string, any>>(BOT_CONFIG_PATH, {
        mlModeEnabled: true,
        passiveLearnEnabled: true,
        dataSyncMode: 'sync_all',
      });
      fs.writeFileSync(
        BOT_CONFIG_PATH,
        JSON.stringify({ ...prevCfg, dataSyncMode: 'sync_all' }, null, 2),
        'utf-8',
      );
      fs.writeFileSync(MEDIA_RESCAN_FLAG_PATH, new Date().toISOString(), 'utf-8');
      return NextResponse.json({
        success: true,
        message: 'Full WhatsApp media download & customer profiling rescan queued (images, PDFs, Excel, TXT, Word, voice notes).',
      });
    }
    return NextResponse.json({ error: 'Unsupported action' }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Action failed' }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  const user = await getAuthenticatedUser(request);
  if (!user || !isAnyAuthenticated(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const fileParam = (searchParams.get('file') || '').trim();

  // 1. Stream saved image / PDF / Excel / TXT / Word / audio file securely for inline preview or download
  if (fileParam) {
    const safeName = path.basename(fileParam);
    if (!safeName || safeName !== fileParam || safeName.includes('..')) {
      return NextResponse.json({ error: 'Invalid file name' }, { status: 400 });
    }
    const fullPath = path.join(MEDIA_DIR, safeName);
    if (!fullPath.startsWith(MEDIA_DIR) || !fs.existsSync(fullPath)) {
      return NextResponse.json({ error: 'Media file not found' }, { status: 404 });
    }
    if (searchParams.get('previewText') === '1') {
      const raw = fs.readFileSync(fullPath);
      const text = raw.subarray(0, 16384).toString('utf-8');
      return NextResponse.json({
        success: true,
        fileName: safeName,
        sizeBytes: raw.length,
        truncated: raw.length > 16384,
        text,
      });
    }
    const buf = fs.readFileSync(fullPath);
    const mime = inferMimeFromFileName(safeName);
    const isDownload = searchParams.get('download') === '1';
    return new NextResponse(buf, {
      status: 200,
      headers: {
        'Content-Type': mime,
        'Content-Disposition': `${isDownload ? 'attachment' : 'inline'}; filename="${safeName.replace(/"/g, '')}"`,
        'Cache-Control': 'private, max-age=300',
      },
    });
  }

  const action = (searchParams.get('action') || 'chats').trim();
  const mediaIndex = loadUnifiedMediaIndex();
  const qrStatus = readJsonSafe<any>(QR_STATUS_PATH, {});
  const pendingHumanMap: Record<string, any> =
    qrStatus?.pendingHuman && typeof qrStatus.pendingHuman === 'object' ? qrStatus.pendingHuman : {};

  await connectToDatabase().catch(() => null);

  // 1b. Global All-Files & Media Vault (filterable by type & search across all chats)
  if (action === 'all_media') {
    const mediaType = (searchParams.get('mediaType') || 'all').trim().toLowerCase();
    const search = (searchParams.get('search') || '').trim().toLowerCase();
    let list = [...mediaIndex].reverse();

    const kindCounts = {
      all: list.length,
      image: list.filter((m) => m.kind === 'image').length,
      pdf: list.filter((m) => m.kind === 'pdf').length,
      excel: list.filter((m) => m.kind === 'excel').length,
      text: list.filter((m) => m.kind === 'text' || m.kind === 'word' || m.kind === 'document').length,
      audio: list.filter((m) => m.kind === 'audio' || m.kind === 'video').length,
    };

    if (mediaType !== 'all') {
      if (mediaType === 'text') {
        list = list.filter((m) => m.kind === 'text' || m.kind === 'word' || m.kind === 'document');
      } else if (mediaType === 'audio') {
        list = list.filter((m) => m.kind === 'audio' || m.kind === 'video');
      } else {
        list = list.filter((m) => m.kind === mediaType);
      }
    }

    if (search) {
      list = list.filter(
        (m) =>
          String(m.chatKey || '').toLowerCase().includes(search) ||
          String(m.senderPhone || '').toLowerCase().includes(search) ||
          String(m.originalName || '').toLowerCase().includes(search) ||
          String(m.caption || '').toLowerCase().includes(search) ||
          String(m.extractedSummary || '').toLowerCase().includes(search),
      );
    }

    return NextResponse.json({
      success: true,
      kindCounts,
      total: list.length,
      files: list.slice(0, 400).map(attachMediaUrls),
    });
  }

  // 2. Single chat thread messages + customer profile + all media files (WhatsApp Web view)
  if (action === 'messages') {
    const chatKey = (searchParams.get('chatKey') || '').trim();
    if (!chatKey) {
      return NextResponse.json({ error: 'chatKey is required' }, { status: 400 });
    }
    const vecRows: any[] = await WhatsappQaVector.find({ chatKey })
      .sort({ createdAt: -1 })
      .limit(150)
      .lean()
      .catch(() => []);
    vecRows.reverse();

    // Load linked customer profile from whatsapp_chat_profiles
    let profileDoc: any = null;
    try {
      const profilesCol = isPostgresEnabled()
        ? getPgCollection('whatsapp_chat_profiles')
        : (await import('mongoose')).default.connection?.db?.collection('whatsapp_chat_profiles');
      if (profilesCol) {
        profileDoc = await profilesCol.findOne({ chatKey }).catch(() => null);
      }
    } catch {
      profileDoc = null;
    }

    const chatPhone10 = last10(
      profileDoc?.phoneNumber || vecRows.find((r) => r.phoneNumber)?.phoneNumber || chatKey,
    );

    const chatMedia = mediaIndex
      .filter((m) => {
        const keyMatch = String(m.chatKey || '').trim().toLowerCase() === chatKey.toLowerCase();
        const phoneMatch = Boolean(chatPhone10 && chatPhone10.length === 10 && last10(m.senderPhone) === chatPhone10);
        return keyMatch || phoneMatch;
      })
      .reverse()
      .map(attachMediaUrls);

    const messages = vecRows.map((row: any, idx: number) => ({
      id: String(row._id || `msg_${idx}`),
      chatKey: String(row.chatKey || chatKey),
      senderName: String(row.senderName || row.chatKey || chatKey),
      phoneNumber: String(row.phoneNumber || ''),
      messageType: String(row.messageType || 'text'),
      questionText: String(row.questionText || ''),
      imageSummary: String(row.imageSummary || ''),
      replyText: String(row.replyText || ''),
      replySource: String(row.replySource || ''),
      confidenceScore: Number(row.confidenceScore || 0),
      wasRepliedByBot: Boolean(row.wasRepliedByBot),
      learnedFromHuman: Boolean(row.learnedFromHuman),
      matchedReceipt: String(row.matchedReceipt || ''),
      extractedMarkas: Array.isArray(row.extractedMarkas) ? row.extractedMarkas : [],
      extractedReceipts: Array.isArray(row.extractedReceipts) ? row.extractedReceipts : [],
      createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : new Date().toISOString(),
    }));

    return NextResponse.json({
      success: true,
      chatKey,
      pendingInfo: pendingHumanMap[chatKey] || null,
      profile: profileDoc
        ? {
            chatKey: String(profileDoc.chatKey || chatKey),
            senderName: String(profileDoc.senderName || chatKey),
            phoneNumber: String(profileDoc.phoneNumber || chatPhone10 || ''),
            linkedClientParty: String(profileDoc.linkedClientParty || ''),
            preferredLanguage: String(profileDoc.preferredLanguage || profileDoc.lang || 'hinglish'),
            linkedMarkas: Array.isArray(profileDoc.linkedMarkas) ? profileDoc.linkedMarkas : [],
            linkedReceipts: Array.isArray(profileDoc.linkedReceipts) ? profileDoc.linkedReceipts : [],
            linkedContainers: Array.isArray(profileDoc.linkedContainers) ? profileDoc.linkedContainers : [],
            profileSummaryText: String(profileDoc.profileSummaryText || ''),
            profileChunks: Array.isArray(profileDoc.profileChunks) ? profileDoc.profileChunks.slice(-8) : [],
            totalMessages: Number(profileDoc.totalMessages || messages.length),
          }
        : null,
      messages,
      mediaFiles: chatMedia,
    });
  }

  // 3. Chat list grouped with filter tabs: all | bot_replied | pending | media
  const filter = (searchParams.get('filter') || 'all').trim().toLowerCase();
  const search = (searchParams.get('search') || '').trim().toLowerCase();

  const recentVecs: any[] = await WhatsappQaVector.find({})
    .sort({ createdAt: -1 })
    .limit(500)
    .lean()
    .catch(() => []);

  const knownChats = readJsonSafe<any[]>(KNOWN_CHATS_PATH, []);

  interface ChatSummary {
    chatKey: string;
    senderName: string;
    phoneNumber: string;
    lastMessage: string;
    lastReply: string;
    lastReplySource: string;
    lastTime: string;
    totalMessages: number;
    botRepliedCount: number;
    hasBotReply: boolean;
    isPendingCoordinator: boolean;
    mediaCount: number;
    latestMediaKind: string;
  }

  const chatMap = new Map<string, ChatSummary>();

  const ensureChat = (key: string, name?: string, phone?: string, ts?: string): ChatSummary => {
    const cleanKey = String(key || '').trim();
    const existing = chatMap.get(cleanKey);
    if (existing) {
      if (!existing.phoneNumber && phone) existing.phoneNumber = phone;
      if (ts && ts > existing.lastTime) existing.lastTime = ts;
      return existing;
    }
    const created: ChatSummary = {
      chatKey: cleanKey,
      senderName: String(name || cleanKey),
      phoneNumber: String(phone || ''),
      lastMessage: '',
      lastReply: '',
      lastReplySource: '',
      lastTime: ts || '',
      totalMessages: 0,
      botRepliedCount: 0,
      hasBotReply: false,
      isPendingCoordinator: Boolean(pendingHumanMap[cleanKey]),
      mediaCount: 0,
      latestMediaKind: '',
    };
    chatMap.set(cleanKey, created);
    return created;
  };

  for (const row of recentVecs) {
    const ck = String(row.chatKey || '').trim();
    if (!ck) continue;
    const ts = row.createdAt ? new Date(row.createdAt).toISOString() : '';
    const c = ensureChat(ck, row.senderName || ck, row.phoneNumber || '', ts);
    c.totalMessages += 1;
    if (row.wasRepliedByBot && row.replyText) {
      c.botRepliedCount += 1;
      c.hasBotReply = true;
    }
    if (!c.lastMessage) {
      c.lastMessage = String(row.questionText || row.imageSummary || '[Media]').slice(0, 120);
      c.lastReply = String(row.replyText || '').slice(0, 120);
      c.lastReplySource = String(row.replySource || '');
      if (ts) c.lastTime = ts;
    }
    if (row.messageType === 'image' || row.messageType === 'document' || row.messageType === 'audio' || row.messageType === 'voice') {
      c.mediaCount += 1;
      if (!c.latestMediaKind) c.latestMediaKind = String(row.messageType);
    }
  }

  for (const m of mediaIndex) {
    const ck = String(m.chatKey || '').trim();
    if (!ck) continue;
    const c = ensureChat(ck, ck, m.senderPhone || '', m.createdAt || '');
    c.mediaCount += 1;
    c.latestMediaKind = m.kind;
    if (!c.lastMessage) c.lastMessage = m.caption || `[${m.kind.toUpperCase()}] ${m.originalName}`;
  }

  for (const [pKey, pVal] of Object.entries(pendingHumanMap)) {
    const ts = pVal?.ts ? new Date(Number(pVal.ts) * 1000).toISOString() : '';
    const c = ensureChat(pKey, pKey, '', ts);
    c.isPendingCoordinator = true;
    if (!c.lastMessage && pVal?.question) c.lastMessage = String(pVal.question).slice(0, 120);
  }

  for (const kc of knownChats.slice(0, 120)) {
    const ck = String(kc?.chatKey || kc?.name || '').trim();
    if (!ck) continue;
    ensureChat(ck, kc?.name || ck, kc?.phone || '', '');
  }

  const allChats = Array.from(chatMap.values()).sort((a, b) => {
    if (b.lastTime !== a.lastTime) return b.lastTime.localeCompare(a.lastTime);
    return b.totalMessages - a.totalMessages;
  });

  const counts = {
    all: allChats.length,
    bot_replied: allChats.filter((c) => c.hasBotReply).length,
    pending: allChats.filter((c) => c.isPendingCoordinator).length,
    media: allChats.filter((c) => c.mediaCount > 0).length,
    totalMediaFiles: mediaIndex.length,
  };

  let filtered = allChats;
  if (filter === 'bot_replied') filtered = filtered.filter((c) => c.hasBotReply);
  else if (filter === 'pending') filtered = filtered.filter((c) => c.isPendingCoordinator);
  else if (filter === 'media') filtered = filtered.filter((c) => c.mediaCount > 0);

  if (search) {
    filtered = filtered.filter(
      (c) =>
        c.chatKey.toLowerCase().includes(search) ||
        c.senderName.toLowerCase().includes(search) ||
        c.phoneNumber.toLowerCase().includes(search) ||
        c.lastMessage.toLowerCase().includes(search) ||
        c.lastReply.toLowerCase().includes(search),
    );
  }

  const recentMedia = mediaIndex.slice(-60).reverse().map(attachMediaUrls);

  return NextResponse.json({
    success: true,
    counts,
    chats: filtered.slice(0, 150),
    recentMedia,
  });
}
