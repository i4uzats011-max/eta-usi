import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import {
  isClearanceUserAuthenticated,
  isSalesHeadAuthenticated,
  isSalesPersonOrHeadAuthenticated,
  isStaffOrAdminAuthenticated,
} from '@/lib/auth';
import { runStockBalanceMlAudit, trainStockBalanceMlModel } from '@/lib/stockBalanceMlEngine';
import { runChinaWarehouseSync } from '@/lib/chinaSyncEngine';
import { acceptChinaStatusForReceipt } from '@/lib/loadingOptimizer';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import ChinaSyncMismatch from '@/models/ChinaSyncMismatch';
import InventoryExceptionLog from '@/models/InventoryExceptionLog';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function isAuthorized(req: NextRequest): boolean {
  return (
    isStaffOrAdminAuthenticated(req) ||
    isSalesPersonOrHeadAuthenticated(req) ||
    isClearanceUserAuthenticated(req)
  );
}

/**
 * GET /api/ml/stock-balance-audit
 * Returns the full 6-Pillar ML Stock Balance Reconciliation Exception Report:
 *   - Our DB Warehouse (Total Received, Loaded in Container, Balance Available)
 *   - China Warehouse (Total Received = Delivered + Balance, Delivered from China, Balance Available)
 *   - Exact Diffs (China - DB) across CTN / CBM / KG
 *   - Hard-coded strict accounting checks + Trained ML Anomaly Score & Root Cause
 */
export async function GET(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const { searchParams } = new URL(req.url);
    const warehouse = searchParams.get('warehouse')?.trim() || 'ALL';
    const onlyExceptions = searchParams.get('onlyExceptions') === 'true';

    const report = await runStockBalanceMlAudit({
      warehouse,
      onlyExceptions,
      retrainIfMissing: true,
    });

    return NextResponse.json({
      success: true,
      report,
    });
  } catch (error: any) {
    console.error('[GET /api/ml/stock-balance-audit] Error:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to compute ML Stock Balance Audit' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/ml/stock-balance-audit
 * Actions:
 *   - 'train': Re-trains StockBalanceMlModel on live MongoDB data & returns updated report.
 *   - 'sync_and_train': Runs live China Warehouse sync (RS-21, AS-14, YW-55), trains ML model, returns updated report.
 *   - 'accept_china': Syncs a specific receipt in DB to match China Warehouse balance/dispatched state.
 *   - 'accept_all_china_dispatched': Batch-clears all CHINA_DELIVERED_NOT_LOADED_IN_DB ghost stock in DB.
 *   - 'manual_verify': Updates a receipt's verified balance (CTN / CBM / KG) and resolves its mismatch.
 */
export async function POST(req: NextRequest) {
  if (!isStaffOrAdminAuthenticated(req) && !isClearanceUserAuthenticated(req) && !isSalesHeadAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || 'train').trim().toLowerCase();
    const warehouse = String(body?.warehouse || 'ALL').trim();

    let message = '';

    if (action === 'sync_and_train') {
      const daysBack = Number.isFinite(Number(body?.days_back))
        ? Math.max(3, Math.min(45, Number(body.days_back)))
        : 21;
      const syncRes = await Promise.race([
        runChinaWarehouseSync({ mode: 'sync', warehouse: 'ALL', daysBack }),
        new Promise<any>((resolve) =>
          setTimeout(() => resolve({ timedOut: true, totalChecked: 0 }), 35000)
        ),
      ]);
      const model = await trainStockBalanceMlModel({
        trainedSource: 'manual_china_sync_and_train',
        iterations: 15,
      });
      message = syncRes?.timedOut
        ? `China sync timed out; ML model re-trained on ${model.sampleCount} DB records (${model.validationAccuracyPct}% accuracy).`
        : `Synced ${syncRes?.totalChecked || 0} China WH records & re-trained ML model on ${model.sampleCount} receipts (${model.validationAccuracyPct}% val accuracy).`;
    } else if (action === 'accept_china') {
      const receipt = String(body?.receipt || '').trim();
      const mismatchId = String(body?.mismatch_id || '').trim() || undefined;
      if (!receipt) {
        return NextResponse.json({ error: 'Receipt number is required.' }, { status: 400 });
      }
      const res = await acceptChinaStatusForReceipt({ receipt, mismatch_id: mismatchId });
      message = res.message;
    } else if (action === 'accept_all_china_dispatched') {
      const updateRes = await WarehouseReceipt.updateMany(
        {
          chinaStockState: 1,
          isDelivered: { $ne: true },
          status: { $nin: ['Delivered', 'Fully Loaded'] },
          remainingQuantity: { $gt: 0 },
        },
        {
          $set: {
            remainingQuantity: 0,
            remainingVolume: 0,
            remainingWeight: 0,
            status: 'Fully Loaded',
            stockstatus: 'Dispatched',
            hasMismatch: false,
            lastChinaSyncAt: new Date(),
          },
        }
      );
      message = `Cleared ${updateRes.modifiedCount || 0} China-delivered receipt(s) to Dispatched / 0 balance in DB.`;
    } else if (action === 'manual_verify') {
      const receipt = String(body?.receipt || '').trim();
      if (!receipt) {
        return NextResponse.json({ error: 'Receipt number is required.' }, { status: 400 });
      }
      const remCtn = Math.max(0, Math.round(Number(body?.cartons ?? 0)));
      const remCbm = Math.max(0, Math.round(Number(body?.cbm ?? 0) * 1000) / 1000);
      const remWt = Math.max(0, Math.round(Number(body?.weight_kg ?? 0) * 100) / 100);
      const isDispatched = remCtn <= 0;

      const doc: any = await WarehouseReceipt.findOne({ receipt }).lean();
      if (!doc) {
        return NextResponse.json({ error: `Receipt ${receipt} not found.` }, { status: 404 });
      }
      const nextOrigQty = Math.max(remCtn, Number(doc.quantity || 0));
      const nextLoadedQty = Math.max(0, nextOrigQty - remCtn);
      const nextOrigCbm = Math.max(remCbm, parseFloat(String(doc.volume || 0)) || 0);
      const nextOrigWt = Math.max(remWt, parseFloat(String(doc.weight || 0)) || 0);

      await WarehouseReceipt.updateOne(
        { _id: doc._id },
        {
          $set: {
            quantity: nextOrigQty,
            loadedQuantity: nextLoadedQty,
            remainingQuantity: remCtn,
            remainingVolume: remCbm,
            remainingWeight: remWt,
            loadedVolume: Math.max(0, Math.round((nextOrigCbm - remCbm) * 1000) / 1000),
            loadedWeight: Math.max(0, Math.round((nextOrigWt - remWt) * 100) / 100),
            chinaReceivedQty: nextOrigQty,
            chinaDeliveredQty: nextLoadedQty,
            chinaBalanceQty: remCtn,
            chinaReceivedVolume: nextOrigCbm,
            chinaDeliveredVolume: Math.max(0, Math.round((nextOrigCbm - remCbm) * 1000) / 1000),
            chinaBalanceVolume: remCbm,
            chinaReceivedWeight: nextOrigWt,
            chinaDeliveredWeight: Math.max(0, Math.round((nextOrigWt - remWt) * 100) / 100),
            chinaBalanceWeight: remWt,
            status: isDispatched ? 'Fully Loaded' : nextLoadedQty > 0 ? 'Partially Loaded' : 'Received in Warehouse',
            stockstatus: isDispatched ? 'Dispatched' : nextLoadedQty > 0 ? 'Partially Dispatched' : 'In Stock',
            chinaStockState: isDispatched ? 1 : 0,
            hasMismatch: false,
            lastChinaSyncAt: new Date(),
            isVerified: true,
            verifiedAt: new Date(),
          },
        }
      );

      await Promise.all([
        ChinaSyncMismatch.updateMany(
          { receipt, status: 'PENDING' },
          {
            $set: {
              status: 'RESOLVED',
              resolutionAction: 'MANUAL',
              resolvedAt: new Date(),
              resolutionNotes: `Verified via ML Stock Balance Report (${remCtn} CTN, ${remCbm} m³, ${remWt} kg)`,
            },
          }
        ).catch(() => null),
        InventoryExceptionLog.updateMany(
          { receipt, status: 'UNRESOLVED' },
          {
            $set: {
              status: 'RESOLVED',
              resolvedAt: new Date(),
              resolutionMethod: 'ML_STOCK_BALANCE_MANUAL_VERIFY',
              resolutionNotes: `Verified balance: ${remCtn} CTN, ${remCbm} m³, ${remWt} kg`,
            },
          }
        ).catch(() => null),
      ]);

      message = `Verified #${receipt} (${remCtn} CTN · ${remCbm.toFixed(2)} m³ · ${remWt} kg) across DB & China snapshot.`;
    } else {
      const model = await trainStockBalanceMlModel({
        trainedSource: 'manual_exception_report_retrain',
        iterations: 15,
      });
      message = `Trained Stock Balance ML v1.0 on ${model.sampleCount} receipts — Val Accuracy ${model.validationAccuracyPct}%, F1 ${model.validationF1Pct}% (${model.exceptionCount} exceptions, ${model.verifiedCount} verified).`;
    }

    const report = await runStockBalanceMlAudit({
      warehouse,
      retrainIfMissing: false,
    });

    return NextResponse.json({
      success: true,
      action,
      message,
      report,
    });
  } catch (error: any) {
    console.error('[POST /api/ml/stock-balance-audit] Error:', error);
    return NextResponse.json(
      { error: error?.message || 'ML stock balance action failed' },
      { status: 500 }
    );
  }
}
