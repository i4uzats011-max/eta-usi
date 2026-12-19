import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import EditLog from '@/models/EditLog';
import { isStaffOrAdminAuthenticated } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!isStaffOrAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const { searchParams } = new URL(req.url);
    const limit = Math.min(200, Math.max(1, parseInt(searchParams.get('limit') || '50', 10)));
    const action = searchParams.get('action');
    const entityType = searchParams.get('entityType');
    const source = searchParams.get('source')?.trim().toUpperCase();
    const search = searchParams.get('search')?.trim();

    const andParts: any[] = [];
    if (action) andParts.push({ action: action.toUpperCase() });
    if (entityType) andParts.push({ entityType });
    if (source === 'ML') {
      andParts.push({ $or: [{ role: 'ml_model' }, { entityType: 'ML_Model' }] });
    } else if (source === 'AGENT') {
      andParts.push({
        $or: [
          { role: 'agent' },
          { entityType: { $in: ['Tracking_Agent', 'Warehouse_Sync_Agent'] } },
        ],
      });
    } else if (source === 'USER') {
      andParts.push({
        role: { $nin: ['ml_model', 'agent'] },
        entityType: { $nin: ['ML_Model', 'Tracking_Agent', 'Warehouse_Sync_Agent'] },
      });
    }
    if (search) {
      andParts.push({
        $or: [
          { entityId: { $regex: search, $options: 'i' } },
          { username: { $regex: search, $options: 'i' } },
          { description: { $regex: search, $options: 'i' } },
        ],
      });
    }
    const query: any = andParts.length === 1 ? andParts[0] : andParts.length > 1 ? { $and: andParts } : {};

    const [logs, total, mlTotal, agentTotal] = await Promise.all([
      EditLog.find(query).sort({ timestamp: -1 }).limit(limit).lean(),
      EditLog.countDocuments(query),
      EditLog.countDocuments({ $or: [{ role: 'ml_model' }, { entityType: 'ML_Model' }] }),
      EditLog.countDocuments({
        $or: [
          { role: 'agent' },
          { entityType: { $in: ['Tracking_Agent', 'Warehouse_Sync_Agent'] } },
        ],
      }),
    ]);

    return NextResponse.json({
      success: true,
      total,
      mlTotal,
      agentTotal,
      limit,
      logs,
    });
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || 'Failed to fetch edit logs' },
      { status: 500 }
    );
  }
}
