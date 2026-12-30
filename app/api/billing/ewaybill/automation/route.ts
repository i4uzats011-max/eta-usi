import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import Bill from '@/models/Bill';
import { ensureAutomationTimerRunning } from '@/lib/ewayBillAutomationAgent';
import {
  OFFICIAL_EWAY_GST_POLICY_RULES,
  evaluateEwayCancelPolicy,
  evaluateEwayExtendPolicy,
} from '@/lib/ewayBillPolicy';
import { resolveUserEwayRights } from '@/lib/auth';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const AUTOMATION_REMOVED_MESSAGE =
  'Automated E-Way Bill cancellation and extension have been permanently removed. Only an authorized person can cancel (within 24 hours of generation, GST Rule 138(9)) or extend validity (within 8 hours before or after expiry, GST Rule 138(10)) manually.';

export async function GET(_req: NextRequest) {
  // Clears any legacy background timer from an older boot and never starts a new one
  ensureAutomationTimerRunning();

  try {
    await connectToDatabase();
    const now = new Date();

    const rawBills = await Bill.find({
      $or: [
        { autoCancelScheduledAt: { $ne: null } },
        { autoExtendScheduledAt: { $ne: null } },
        { eWayBillNo: { $exists: true, $ne: '' } },
      ],
    })
      .select(
        'billNumber receipt sellerName sellerGstin consigneeName buyerName eWayBillNo eWayBillDate eWayBillValidUpto eWayBillStatus isCancelled createdAt autoCancelScheduledAt autoCancelReasonCode autoCancelRemarks autoCancelExecuted autoExtendScheduledAt autoExtendExecuted totalAmount vehicleNumber destination'
      )
      .sort({ updatedAt: -1 })
      .limit(100)
      .lean();

    const scheduledBills = (rawBills || []).map((b: any) => ({
      ...b,
      cancelPolicy: evaluateEwayCancelPolicy(b, now),
      extendPolicy: evaluateEwayExtendPolicy(b, now),
    }));

    return NextResponse.json({
      success: true,
      automationRemoved: true,
      autoCancelEnabled: false,
      autoExtendEnabled: false,
      policyRules: OFFICIAL_EWAY_GST_POLICY_RULES,
      execution: { cancelledCount: 0, extendedCount: 0, results: [] },
      scheduledBills,
      serverTime: now.toISOString(),
    });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err?.message || 'Failed to fetch E-Way Bill status' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const rights = await resolveUserEwayRights(req);
  if (!rights.authenticated) {
    return NextResponse.json({ error: 'Unauthorized: Login required' }, { status: 401 });
  }
  if (!rights.granted) {
    return NextResponse.json({ error: 'Forbidden: E-Way Bill Rights not granted for your account.' }, { status: 403 });
  }

  ensureAutomationTimerRunning();

  try {
    await connectToDatabase();
    const body = await req.json();
    const { action, billId, ewaybill_no } = body;

    if (action === 'schedule_cancel' || action === 'schedule_extend' || action === 'run_now') {
      return NextResponse.json(
        {
          success: false,
          automationRemoved: true,
          error: AUTOMATION_REMOVED_MESSAGE,
        },
        { status: 403 }
      );
    }

    // Allow clearing legacy scheduled timer fields from older bills
    if (action === 'cancel_schedule') {
      let targetBill: any = null;
      if (billId) {
        targetBill = await Bill.findById(billId);
      } else if (ewaybill_no) {
        targetBill = await Bill.findOne({ eWayBillNo: String(ewaybill_no).trim() });
      }
      if (!targetBill) {
        return NextResponse.json({ error: 'Bill record not found for the given ID or E-Way Bill Number.' }, { status: 404 });
      }

      const type = body.scheduleType || 'all';
      if (type === 'cancel' || type === 'all') {
        targetBill.autoCancelScheduledAt = null;
        targetBill.autoCancelExecuted = false;
      }
      if (type === 'extend' || type === 'all') {
        targetBill.autoExtendScheduledAt = null;
        targetBill.autoExtendExecuted = false;
      }
      await targetBill.save();

      return NextResponse.json({
        success: true,
        message: `Legacy timer removed for E-Way Bill ${targetBill.eWayBillNo || targetBill.billNumber}.`,
      });
    }

    return NextResponse.json({ error: 'Invalid action provided.' }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Internal server error' }, { status: 500 });
  }
}
