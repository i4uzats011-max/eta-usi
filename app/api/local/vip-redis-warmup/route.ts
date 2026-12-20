import { NextRequest, NextResponse } from 'next/server';
import { isAnyAuthenticated } from '@/lib/auth';
import { getVipAdminRedisSnapshot, refreshVipAdminRedisSnapshot } from '@/lib/vipRedisKnowledgeCache';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

async function isLoopbackOrAuthenticated(req: NextRequest): Promise<boolean> {
  if (process.env.VERCEL === '1') return false;
  const host = (req.headers.get('host') || '').toLowerCase();
  const fwd = (req.headers.get('x-forwarded-for') || '').trim();
  const isLoopback = !fwd && (host.startsWith('127.0.0.1:') || host.startsWith('localhost:') || host === '127.0.0.1' || host === 'localhost');
  if (isLoopback) return true;
  return Boolean(await isAnyAuthenticated(req));
}

export async function GET(req: NextRequest) {
  if (!(await isLoopbackOrAuthenticated(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const snap = await getVipAdminRedisSnapshot();
    return NextResponse.json({
      success: true,
      version: snap.version,
      generatedAt: snap.generatedAt,
      generatedAtIst: snap.generatedAtIst,
      storageBackend: snap.storageBackend,
      counts: snap.counts,
      domains: Object.keys(snap.domains),
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to read VIP Redis snapshot' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!(await isLoopbackOrAuthenticated(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const snap = await refreshVipAdminRedisSnapshot();
    return NextResponse.json({
      success: true,
      refreshed: true,
      version: snap.version,
      generatedAt: snap.generatedAt,
      generatedAtIst: snap.generatedAtIst,
      storageBackend: snap.storageBackend,
      counts: snap.counts,
      domains: Object.keys(snap.domains),
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to warm VIP Redis snapshot' }, { status: 500 });
  }
}
