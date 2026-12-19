import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { getAuthenticatedUser, isAnyAuthenticated } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import { isPostgresEnabled } from '@/lib/postgres';
import { getPgCollection } from '@/lib/pgModelAdapter';
import WhatsappQaVector from '@/models/WhatsappQaVector';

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
      .select('chatKey accountOwnerPhone accountOwnerLast10 phoneNumber senderName messageType createdAt')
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
      knownSidebarCount: number;
      lastSyncedAt: string | null;
      profiles: Array<any>;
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
        knownSidebarCount: 0,
        lastSyncedAt: null,
        profiles: [],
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

  for (const v of vectors as any[]) {
    const b = ensureBucket(v.accountOwnerPhone);
    b.qaVectorsCount++;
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

  return NextResponse.json({
    success: true,
    persistsAcrossLogout: true,
    totalAccounts: accounts.length,
    totalProfiles: (profiles as any[]).length,
    totalVectors: (vectors as any[]).length,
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

    const [profDel, vecDel] = await Promise.all([
      col ? col.deleteMany(profileFilter).catch(() => ({ deletedCount: 0 })) : Promise.resolve({ deletedCount: 0 }),
      WhatsappQaVector.deleteMany(vectorFilter).catch(() => ({ deletedCount: 0 })),
    ]);

    let deletedKnownChats = 0;
    try {
      if (fs.existsSync(KNOWN_CHATS_PATH)) {
        const known = JSON.parse(fs.readFileSync(KNOWN_CHATS_PATH, 'utf-8'));
        if (Array.isArray(known)) {
          const remaining =
            rawTarget === '__ALL__'
              ? []
              : known.filter((item) => {
                  const own = String(item?.accountOwnerPhone || '').replace(/\D/g, '');
                  if (rawTarget === 'untagged_legacy') return Boolean(own);
                  return own !== targetDigits && own.slice(-10) !== targetDigits.slice(-10);
                });
          deletedKnownChats = known.length - remaining.length;
          fs.writeFileSync(KNOWN_CHATS_PATH, JSON.stringify(remaining, null, 2), 'utf-8');
        }
      }
    } catch {
      // non-fatal sidebar cache cleanup
    }

    return NextResponse.json({
      success: true,
      deletedBy: auth.user.username,
      target: rawTarget,
      deletedProfiles: Number((profDel as any)?.deletedCount || 0),
      deletedVectors: Number((vecDel as any)?.deletedCount || 0),
      deletedKnownChats,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Delete failed' }, { status: 500 });
  }
}
