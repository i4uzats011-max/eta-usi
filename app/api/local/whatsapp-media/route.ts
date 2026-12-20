import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { getAuthenticatedUser, isAnyAuthenticated } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import WhatsappQaVector from '@/models/WhatsappQaVector';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const DATA_DIR = path.join(process.cwd(), 'ml_customs', 'data');
const MEDIA_DIR = path.join(DATA_DIR, 'whatsapp_media');
const MEDIA_INDEX_PATH = path.join(DATA_DIR, 'whatsapp_media_index.json');
const QR_STATUS_PATH = path.join(DATA_DIR, 'whatsapp_qr_status.json');
const KNOWN_CHATS_PATH = path.join(DATA_DIR, 'whatsapp_known_chats.json');

interface SavedMediaItem {
  id: string;
  chatKey: string;
  senderPhone?: string;
  kind: 'image' | 'pdf' | 'audio' | 'document';
  fileName: string;
  originalName: string;
  mimeType: string;
  caption?: string;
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

function inferMimeFromFileName(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.ogg' || ext === '.opus') return 'audio/ogg';
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.m4a' || ext === '.mp4') return 'audio/mp4';
  return 'application/octet-stream';
}

export async function GET(request: NextRequest) {
  const user = await getAuthenticatedUser(request);
  if (!user || !isAnyAuthenticated(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const fileParam = (searchParams.get('file') || '').trim();

  // 1. Stream saved image / PDF / audio file securely for inline preview or download
  if (fileParam) {
    const safeName = path.basename(fileParam);
    if (!safeName || safeName !== fileParam || safeName.includes('..')) {
      return NextResponse.json({ error: 'Invalid file name' }, { status: 400 });
    }
    const fullPath = path.join(MEDIA_DIR, safeName);
    if (!fullPath.startsWith(MEDIA_DIR) || !fs.existsSync(fullPath)) {
      return NextResponse.json({ error: 'Media file not found' }, { status: 404 });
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
  const mediaIndex = readJsonSafe<SavedMediaItem[]>(MEDIA_INDEX_PATH, []);
  const qrStatus = readJsonSafe<any>(QR_STATUS_PATH, {});
  const pendingHumanMap: Record<string, any> = qrStatus?.pendingHuman && typeof qrStatus.pendingHuman === 'object' ? qrStatus.pendingHuman : {};

  await connectToDatabase().catch(() => null);

  // 2. Single chat thread messages (WhatsApp Web view)
  if (action === 'messages') {
    const chatKey = (searchParams.get('chatKey') || '').trim();
    if (!chatKey) {
      return NextResponse.json({ error: 'chatKey is required' }, { status: 400 });
    }
    const vecRows: any[] = await WhatsappQaVector.find({ chatKey })
      .sort({ createdAt: -1 })
      .limit(120)
      .lean()
      .catch(() => []);
    vecRows.reverse();

    const chatMedia = mediaIndex
      .filter((m) => String(m.chatKey || '').trim().toLowerCase() === chatKey.toLowerCase())
      .map((m) => ({
        ...m,
        previewUrl: `/api/local/whatsapp-media?file=${encodeURIComponent(m.fileName)}`,
        downloadUrl: `/api/local/whatsapp-media?file=${encodeURIComponent(m.fileName)}&download=1`,
      }));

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
      messages,
      mediaFiles: chatMedia,
    });
  }

  // 3. Chat list grouped with filter tabs: all | bot_replied | pending | media
  const filter = (searchParams.get('filter') || 'all').trim().toLowerCase();
  const search = (searchParams.get('search') || '').trim().toLowerCase();

  const recentVecs: any[] = await WhatsappQaVector.find({})
    .sort({ createdAt: -1 })
    .limit(450)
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
    if (row.messageType === 'image' || row.messageType === 'document' || row.messageType === 'audio') {
      c.mediaCount += 1;
      if (!c.latestMediaKind) c.latestMediaKind = String(row.messageType);
    }
  }

  for (const m of mediaIndex) {
    const ck = String(m.chatKey || '').trim();
    if (!ck) continue;
    const c = ensureChat(ck, ck, m.senderPhone || '', m.createdAt || '');
    c.mediaCount += 1;
    if (!c.latestMediaKind) c.latestMediaKind = m.kind;
    if (!c.lastMessage) c.lastMessage = m.caption || `[${m.kind.toUpperCase()}] ${m.originalName}`;
  }

  for (const [pKey, pVal] of Object.entries(pendingHumanMap)) {
    const ts = pVal?.ts ? new Date(Number(pVal.ts) * 1000).toISOString() : '';
    const c = ensureChat(pKey, pKey, '', ts);
    c.isPendingCoordinator = true;
    if (!c.lastMessage && pVal?.question) c.lastMessage = String(pVal.question).slice(0, 120);
  }

  for (const kc of knownChats.slice(0, 60)) {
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

  const recentMedia = mediaIndex.slice(-30).reverse().map((m) => ({
    ...m,
    previewUrl: `/api/local/whatsapp-media?file=${encodeURIComponent(m.fileName)}`,
    downloadUrl: `/api/local/whatsapp-media?file=${encodeURIComponent(m.fileName)}&download=1`,
  }));

  return NextResponse.json({
    success: true,
    counts,
    chats: filtered.slice(0, 100),
    recentMedia,
  });
}
