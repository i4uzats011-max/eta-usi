import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { getAuthenticatedUser, isAnyAuthenticated } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import { isPostgresEnabled } from '@/lib/postgres';
import { getPgCollection } from '@/lib/pgModelAdapter';
import WhatsappQaVector from '@/models/WhatsappQaVector';
import { countWhatsappDiskMedia, purgeWhatsappDiskMediaAndCaches } from '@/lib/whatsappMediaCleanup';

export const dynamic = 'force-dynamic';

const DATA_DIR = path.join(process.cwd(), 'ml_customs', 'data');
const KNOWN_CHATS_PATH = path.join(DATA_DIR, 'whatsapp_known_chats.json');

function requireDeveloper(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return { ok: false as const, res: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  }
  const user = getAuthenticatedUser(req);
  if (user.role !== 'developer') {
    return {
      ok: false as const,
      res: NextResponse.json({ error: 'Developer Tab access strictly required.' }, { status: 403 }),
    };
  }
  return { ok: true as const, user };
}

async function getProfilesCol() {
  if (isPostgresEnabled()) return getPgCollection('whatsapp_chat_profiles');
  const mongoose = (await import('mongoose')).default;
  return mongoose.connection?.db?.collection('whatsapp_chat_profiles') || null;
}

export async function GET(req: NextRequest) {
  const auth = requireDeveloper(req);
  if (!auth.ok) return auth.res;

  await connectToDatabase().catch(() => {});
  const col = await getProfilesCol();
  const [profiles, vectors] = await Promise.all([
    col ? col.find({}).sort({ lastInteractionAt: -1 }).limit(1500).toArray().catch(() => []) : Promise.resolve([]),
    WhatsappQaVector.find({})
      .select('chatKey accountOwnerPhone accountOwnerLast10 phoneNumber senderName messageType questionText imageSummary createdAt')
      .sort({ createdAt: -1 })
      .limit(3000)
      .lean()
      .catch(() => []),
  ]);

  let knownChats: any[] = [];
  try {
    if (fs.existsSync(KNOWN_CHATS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(KNOWN_CHATS_PATH, 'utf-8'));
      if (Array.isArray(parsed)) knownChats = parsed;
    }
  } catch {
    knownChats = [];
  }

  const buckets = new Map<
    string,
    {
      accountOwnerPhone: string;
      profilesCount: number;
      withPhoneCount: number;
      clientLinkedCount: number;
      qaVectorsCount: number;
      imagesCount: number;
      documentsCount: number;
      knownSidebarCount: number;
      lastSyncedAt: string | null;
      profiles: Array<any>;
      mediaDocs: Array<any>;
    }
  >();

  const ensureBucket = (rawOwner?: string) => {
    const key = String(rawOwner || '').replace(/\D/g, '') || 'untagged_legacy';
    let b = buckets.get(key);
    if (!b) {
      b = {
        accountOwnerPhone: key,
        profilesCount: 0,
        withPhoneCount: 0,
        clientLinkedCount: 0,
        qaVectorsCount: 0,
        imagesCount: 0,
        documentsCount: 0,
        knownSidebarCount: 0,
        lastSyncedAt: null,
        profiles: [],
        mediaDocs: [],
      };
      buckets.set(key, b);
    }
    return b;
  };

  for (const p of profiles as any[]) {
    const b = ensureBucket(p.accountOwnerPhone);
    b.profilesCount++;
    if (p.phoneNumber) b.withPhoneCount++;
    if (p.linkedClientParty || p.linkedPartyProfileId) b.clientLinkedCount++;
    const ts = p.lastInteractionAt ? new Date(p.lastInteractionAt).toISOString() : null;
    if (ts && (!b.lastSyncedAt || ts > b.lastSyncedAt)) b.lastSyncedAt = ts;
    if (b.profiles.length < 40) {
      b.profiles.push({
        chatKey: p.chatKey,
        senderName: p.senderName || p.chatKey,
        phoneNumber: p.phoneNumber || '',
        linkedClientParty: p.linkedClientParty || '',
        linkedPartyProfileId: p.linkedPartyProfileId || '',
        linkedMarkas: Array.isArray(p.linkedMarkas) ? p.linkedMarkas : [],
        linkedReceipts: Array.isArray(p.linkedReceipts) ? p.linkedReceipts : [],
        profileSummaryText: p.profileSummaryText || '',
        profileChunks: Array.isArray(p.profileChunks) ? p.profileChunks.slice(-2) : [],
        totalMessages: Number(p.totalMessages || 1),
      });
    }
  }

  let totalImages = 0;
  let totalDocuments = 0;
  for (const v of vectors as any[]) {
    const b = ensureBucket(v.accountOwnerPhone);
    b.qaVectorsCount++;
    const summaryText = String(v.imageSummary || '').trim();
    const qText = String(v.questionText || '').trim();
    const msgType = String(v.messageType || '');
    const isDocument = msgType === 'document' || /\[?(PDF|DOC):/i.test(qText) || /^(PDF|SHEET|DOCX|DOC)\(/i.test(summaryText);
    const isImage = !isDocument && (msgType === 'image' || /^\[Image\]/i.test(qText) || (Boolean(summaryText) && !/^(PDF|SHEET|DOCX|DOC)\(/i.test(summaryText)));
    if (isDocument) {
      b.documentsCount++;
      totalDocuments++;
    } else if (isImage) {
      b.imagesCount++;
      totalImages++;
    }
    if ((isDocument || isImage) && b.mediaDocs.length < 30) {
      b.mediaDocs.push({
        chatKey: String(v.chatKey || ''),
        senderName: String(v.senderName || v.chatKey || 'Client'),
        kind: isDocument ? 'document' : 'image',
        title: qText.slice(0, 120) || (isDocument ? '[PDF Document]' : '[Image]'),
        summary: summaryText.slice(0, 220),
        createdAt: v.createdAt ? new Date(v.createdAt).toISOString() : null,
      });
    }
    const ts = v.createdAt ? new Date(v.createdAt).toISOString() : null;
    if (ts && (!b.lastSyncedAt || ts > b.lastSyncedAt)) b.lastSyncedAt = ts;
  }

  for (const kc of knownChats) {
    const b = ensureBucket(kc?.accountOwnerPhone);
    b.knownSidebarCount++;
  }

  const accounts = Array.from(buckets.values()).sort((a, b) =>
    (b.lastSyncedAt || '').localeCompare(a.lastSyncedAt || ''),
  );
  const diskMediaFiles = countWhatsappDiskMedia(DATA_DIR);

  return NextResponse.json({
    success: true,
    persistsAcrossLogout: true,
    totalAccounts: accounts.length,
    totalProfiles: (profiles as any[]).length,
    totalVectors: (vectors as any[]).length,
    totalImages,
    totalDocuments,
    diskMediaFiles,
    totalKnownSidebarContacts: knownChats.length,
    accounts,
  });
}

export async function DELETE(req: NextRequest) {
  const auth = requireDeveloper(req);
  if (!auth.ok) return auth.res;

  try {
    const body = await req.json().catch(() => ({}));
    const rawTarget = String(body?.accountOwnerPhone || '').trim();
    if (!rawTarget) {
      return NextResponse.json({ error: 'accountOwnerPhone is required' }, { status: 400 });
    }

    await connectToDatabase().catch(() => {});
    const col = await getProfilesCol();

    let profileFilter: Record<string, any> = {};
    let vectorFilter: Record<string, any> = {};
    const targetDigits = rawTarget.replace(/\D/g, '');

    if (rawTarget === '__ALL__') {
      profileFilter = {};
      vectorFilter = {};
    } else if (rawTarget === 'untagged_legacy') {
      profileFilter = { $or: [{ accountOwnerPhone: { $exists: false } }, { accountOwnerPhone: '' }] };
      vectorFilter = { $or: [{ accountOwnerPhone: { $exists: false } }, { accountOwnerPhone: '' }] };
    } else if (targetDigits) {
      const last10 = targetDigits.slice(-10);
      profileFilter = {
        $or: [{ accountOwnerPhone: targetDigits }, ...(last10.length >= 10 ? [{ accountOwnerLast10: last10 }] : [])],
      };
      vectorFilter = {
        $or: [{ accountOwnerPhone: targetDigits }, ...(last10.length >= 10 ? [{ accountOwnerLast10: last10 }] : [])],
      };
    } else {
      return NextResponse.json({ error: 'Invalid accountOwnerPhone' }, { status: 400 });
    }

    const existingMatchingProfiles = col
      ? await col.find(profileFilter).limit(2000).toArray().catch(() => [])
      : [];
    const deletedChatKeys = (existingMatchingProfiles as any[])
      .map((p) => String(p?.chatKey || '').trim())
      .filter(Boolean);

    const [profDel, vecDel] = await Promise.all([
      col ? col.deleteMany(profileFilter).catch(() => ({ deletedCount: 0 })) : Promise.resolve({ deletedCount: 0 }),
      WhatsappQaVector.deleteMany(vectorFilter).catch(() => ({ deletedCount: 0 })),
    ]);

    const diskPurge = purgeWhatsappDiskMediaAndCaches({
      rawTarget,
      deletedChatKeys,
      dataDir: DATA_DIR,
    });

    return NextResponse.json({
      success: true,
      deletedBy: auth.user.username,
      target: rawTarget,
      deletedProfiles: Number((profDel as any)?.deletedCount || 0),
      deletedVectors: Number((vecDel as any)?.deletedCount || 0),
      deletedKnownChats: diskPurge.deletedKnownChats,
      deletedMediaFiles: diskPurge.deletedMediaFiles,
      clearedCacheEntries: diskPurge.clearedCacheEntries,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Delete failed' }, { status: 500 });
  }
}
