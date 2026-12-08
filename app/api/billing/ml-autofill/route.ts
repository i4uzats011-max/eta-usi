import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import { isBillerAuthenticated, isStaffOrAdminAuthenticated, resolveUserEwayRights } from '@/lib/auth';
import { predictBillingAndEwayAutofill, tuneBillingAutofillMlModel, VEHICLE_TYPE_PROFILES } from '@/lib/billingAutofillMlModel';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const rights = await resolveUserEwayRights(req);
  if (!rights.authenticated && !isBillerAuthenticated(req) && !isStaffOrAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  return NextResponse.json({
    success: true,
    vehicleTypes: VEHICLE_TYPE_PROFILES,
  });
}

export async function POST(req: NextRequest) {
  const rights = await resolveUserEwayRights(req);
  if (!rights.authenticated || (!rights.granted && !isBillerAuthenticated(req) && !isStaffOrAdminAuthenticated(req))) {
    return NextResponse.json({ error: 'Unauthorized or E-Way/Billing rights missing' }, { status: 403 });
  }

  try {
    await connectToDatabase();
    const body = await req.json();
    if (body?.action === 'tune') {
      const tuneRes = await tuneBillingAutofillMlModel({
        iterations: Number(body?.iterations) || 40,
        triggerSource: 'billing_api_manual_tune',
      });
      return NextResponse.json({ success: true, tuned: true, summary: tuneRes });
    }
    const res = await predictBillingAndEwayAutofill({
      container: String(body?.container || '').trim(),
      marka: String(body?.marka || '').trim(),
      quantity: body?.quantity !== undefined && body?.quantity !== '' ? Number(body.quantity) : undefined,
      unit: body?.unit ? String(body.unit) : undefined,
      overrideRate: body?.overrideRate !== undefined && Number(body.overrideRate) > 0 ? Number(body.overrideRate) : undefined,
      vehicleType: body?.vehicleType ? String(body.vehicleType) : undefined,
      vehicleNumber: body?.vehicleNumber ? String(body.vehicleNumber) : undefined,
      itemType: body?.itemType ? String(body.itemType) : undefined,
      sellerId: body?.sellerId ? String(body.sellerId) : undefined,
    });
    return NextResponse.json(res);
  } catch (err: any) {
    console.error('[Billing ML AutoFill Error]:', err);
    return NextResponse.json(
      { success: false, error: err?.message || 'ML Auto-Fill failed' },
      { status: 500 }
    );
  }
}
