import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import { computePublicItemRateEstimate } from '@/lib/publicRateEstimator';
import {
  buildAccessDeniedCalculationReply,
  evaluateMlAccessControlAsync,
} from '@/lib/mlAccessControlFirewall';
import ApiUsageLog from '@/models/ApiUsageLog';

export const dynamic = 'force-dynamic';

/**
 * Public Item Name Freight Rate Estimator API:
 *   - Accessible to homepage & public tracking visitors WITHOUT login
 *   - Enforces ML Access Control Firewall (strictly blocks calculation formulas, raw costing,
 *     margin %, actual ocean container serials & any historical party quotes)
 *   - Returns ONLY As-On-Today Estimated Freight Rate (incorporating learned Sales Head margin)
 */
export async function POST(req: NextRequest) {
  const startedAt = Date.now();
  try {
    const body = await req.json();
    const itemName = String(body?.itemName || body?.query || '').trim();
    const weightKg = body?.weightKg;
    const volumeCbm = body?.volumeCbm;
    const pieceCount = body?.pieceCount;
    const origin = String(body?.origin || '').trim();
    const destination = String(body?.destination || '').trim();

    if (!itemName || itemName.length < 2) {
      return NextResponse.json(
        { error: 'Please enter an item name (e.g. LED Charger, Solar Panel, Kids Toys).' },
        { status: 400 }
      );
    }

    await connectToDatabase();

    // Run inbuilt ML Access Control Policy Classifier (Role = PUBLIC)
    const acl = await evaluateMlAccessControlAsync({
      queryText: itemName,
      rawRole: 'public',
      hasTrackingToken: false,
    });

    if (acl.detectedIntent.startsWith('BLOCKED_')) {
      const blockedMsg = buildAccessDeniedCalculationReply({
        userLang: /[\u0900-\u097F]/.test(itemName)
          ? 'hindi'
          : /\b(kaise|kitna|purana|pichla|batao)\b/i.test(itemName)
          ? 'hinglish'
          : 'english',
        classification: acl,
      });
      await ApiUsageLog.create({
        apiName: 'ml_access_control_firewall',
        action: 'public_access_blocked',
        endpoint: '/api/public/rate-estimate',
        model: `ml_acl_v${acl.policyVersion}`,
        status: 'blocked',
        latencyMs: Date.now() - startedAt,
        metadata: { detectedIntent: acl.detectedIntent, blockedSignals: acl.blockedSignals },
      }).catch(() => {});

      return NextResponse.json(
        {
          success: false,
          blockedByPolicy: true,
          message: blockedMsg,
        },
        { status: 403 }
      );
    }

    const estimate = await computePublicItemRateEstimate({
      itemName,
      weightKg,
      volumeCbm,
      pieceCount,
      origin,
      destination,
    });

    await ApiUsageLog.create({
      apiName: 'public_rate_estimator',
      action: 'public_item_rate_lookup',
      endpoint: '/api/public/rate-estimate',
      model: 'sales_rate_cost_ml_public',
      status: 'success',
      latencyMs: Date.now() - startedAt,
      metadata: { itemName: estimate.itemName, recommendedUnit: estimate.recommendedUnit },
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      estimate,
      latencyMs: Date.now() - startedAt,
    });
  } catch (err: any) {
    console.error('[Public Rate Estimate Error]:', err);
    return NextResponse.json(
      { error: err?.message || 'Unable to compute estimated rate right now.' },
      { status: 500 }
    );
  }
}
