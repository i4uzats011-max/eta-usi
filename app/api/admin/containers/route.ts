import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import { isPostgresEnabled, pgQuery } from '@/lib/postgres';
import Shipment from '@/models/Shipment';
import { isAdminAuthenticated } from '@/lib/auth';

export const dynamic = 'force-dynamic';

let distinctContainersCache: { containers: string[]; cachedAt: number } | null = null;
const CONTAINERS_CACHE_TTL_MS = 30_000;

export async function GET(req: NextRequest) {
  if (!isAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    if (distinctContainersCache && Date.now() - distinctContainersCache.cachedAt < CONTAINERS_CACHE_TTL_MS) {
      return NextResponse.json({ containers: distinctContainersCache.containers });
    }
    let distinctContainers: string[];
    if (isPostgresEnabled()) {
      const { rows } = await pgQuery<{ container: string }>(
        `SELECT DISTINCT container FROM shipments WHERE container IS NOT NULL AND container <> '' ORDER BY container`
      );
      distinctContainers = rows.map((r) => r.container);
    } else {
      await connectToDatabase();
      distinctContainers = await Shipment.distinct('container');
      distinctContainers.sort();
    }
    distinctContainersCache = { containers: distinctContainers, cachedAt: Date.now() };

    return NextResponse.json({ containers: distinctContainers });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to fetch distinct containers' }, { status: 500 });
  }
}
