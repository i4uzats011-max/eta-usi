import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Container from '@/models/Container';
import User from '@/models/User';
import { isSalesPersonOrHeadAuthenticated, isOperationsHeadAuthenticated } from '@/lib/auth';

export const dynamic = 'force-dynamic';

let salesOptionsCache: { key: string; data: any; cachedAt: number } | null = null;
const OPTIONS_CACHE_TTL_MS = 60_000;

export async function GET(req: NextRequest) {
  if (!isSalesPersonOrHeadAuthenticated(req) && !isOperationsHeadAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const { searchParams } = new URL(req.url);
    const selectedWarehouse = searchParams.get('warehouse')?.trim();
    const forceRefresh = searchParams.get('refresh') === '1';
    const cacheKey = selectedWarehouse || 'ALL';

    if (!forceRefresh && salesOptionsCache && salesOptionsCache.key === cacheKey && Date.now() - salesOptionsCache.cachedAt < OPTIONS_CACHE_TTL_MS) {
      return NextResponse.json(salesOptionsCache.data);
    }

    const dateQuery: Record<string, any> = {};
    if (selectedWarehouse && selectedWarehouse !== 'ALL') {
      dateQuery.warehouse = new RegExp(`^${selectedWarehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    }

    // Run all 5 metadata queries in parallel
    const [rawWarehouses, rawDates, containers, rawMarkas, salesTeam] = await Promise.all([
      WarehouseReceipt.distinct('warehouse'),
      WarehouseReceipt.distinct('date', dateQuery),
      Container.find({})
        .select('container containerNumber loadingDate warehouse planStatus status totalQuantity totalVolume totalWeight destinationDate eta shippedTo shippedFrom portDate rawEta etaUpdatedAt updatedAt')
        .sort({ createdAt: -1 })
        .limit(300)
        .lean(),
      WarehouseReceipt.distinct('mainMarka'),
      User.find({ role: 'sales_person', isActive: true }).select('username name phone').lean(),
    ]);

    const warehouses = Array.from(
      new Set([
        'RS-21',
        'AS-14',
        'YW-55',
        'KS-29',
        ...(rawWarehouses || [])
          .filter((w: any) => typeof w === 'string' && w.trim().length > 0)
          .map((w: string) => w.trim()),
      ])
    ).sort();

    const dates = (rawDates || [])
      .filter((d: any) => typeof d === 'string' && d.trim().length > 0)
      .sort((a: string, b: string) => b.localeCompare(a));

    const markas = (rawMarkas || [])
      .filter((m: any) => typeof m === 'string' && m.trim().length > 0)
      .sort();

    const payload = {
      success: true,
      warehouses: warehouses.length > 0 ? warehouses : ['Guangzhou', 'Yiwu', 'Ningbo', 'Shenzhen', 'Foshan'],
      dates,
      markas,
      containers: containers.map((c: any) => ({
        container: c.container,
        containerNumber: c.containerNumber || '',
        loadingDate: c.loadingDate || '',
        warehouse: c.warehouse || '',
        planStatus: c.planStatus || c.status || '',
        totalQuantity: c.totalQuantity || 0,
        totalVolume: c.totalVolume || '',
        totalWeight: c.totalWeight || '',
        eta: (c.eta && c.eta !== 'N/A' && c.eta !== 'Pending') ? c.eta : (c.destinationDate || ''),
        portName: c.shippedTo || c.shippedFrom || '',
        portDate: c.portDate || c.rawEta || '',
        lastUpdate: c.etaUpdatedAt
          ? new Date(c.etaUpdatedAt).toISOString().split('T')[0]
          : c.updatedAt
          ? new Date(c.updatedAt).toISOString().split('T')[0]
          : '',
      })),
      salesTeam: salesTeam.map((u: any) => ({
        username: u.username,
        name: u.name || u.username,
        phone: u.phone || '',
      })),
    };

    salesOptionsCache = { key: cacheKey, data: payload, cachedAt: Date.now() };
    return NextResponse.json(payload);
  } catch (error: any) {
    console.error('Error fetching sales options:', error);
    return NextResponse.json({ error: error?.message || 'Server error' }, { status: 500 });
  }
}
