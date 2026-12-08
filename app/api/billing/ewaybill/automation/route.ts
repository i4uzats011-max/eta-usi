import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import Bill from '@/models/Bill';
import {
  runPendingEwayAutomations,
  scheduleAutoCancel,
  scheduleAutoExtend,
  ensureAutomationTimerRunning,
} from '@/lib/ewayBillAutomationAgent';
import { resolveUserEwayRights } from '@/lib/auth';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(req: NextRequest) {
  // Trigger automation timer
  ensureAutomationTimerRunning();

  try {
    await connectToDatabase();
    // Run any currently due tasks
    const runResult = await runPendingEwayAutomations();

    // Fetch bills with pending schedules or active E-Way bills
    const scheduledBills = await Bill.find({
      $or: [
        { autoCancelScheduledAt: { $ne: null } },
        { autoExtendScheduledAt: { $ne: null } },
        { eWayBillNo: { $exists: true, $ne: '' } },
      ],
    })
      .select(
        'billNumber receipt sellerName sellerGstin consigneeName buyerName eWayBillNo eWayBillDate eWayBillValidUpto eWayBillStatus autoCancelScheduledAt autoCancelReasonCode autoCancelRemarks autoCancelExecuted autoExtendScheduledAt autoExtendExecuted totalAmount vehicleNumber destination'
      )
      .sort({ updatedAt: -1 })
      .limit(100)
      .lean();

    return NextResponse.json({
      success: true,
      execution: runResult,
      scheduledBills,
      serverTime: new Date().toISOString(),
    });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err?.message || 'Failed to fetch automation status' }, { status: 500 });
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
    const { action, billId, ewaybill_no, cancelAt, extendAt, reasonCode, remarks, remainingDistance, vehicleNo } = body;

    // Resolve bill
    let targetBill: any = null;
    if (billId) {
      targetBill = await Bill.findById(billId);
    } else if (ewaybill_no) {
      targetBill = await Bill.findOne({ eWayBillNo: String(ewaybill_no).trim() });
    }

    if (!targetBill) {
      return NextResponse.json({ error: 'Bill record not found for the given ID or E-Way Bill Number.' }, { status: 404 });
    }

    // -------------------------------------------------------------
    // Action 1: Schedule Cancellation
    // -------------------------------------------------------------
    if (action === 'schedule_cancel') {
      if (!rights.canCancel) {
        return NextResponse.json({ error: 'Permission denied: Cancel E-Way right required.' }, { status: 403 });
      }
      if (!cancelAt) {
        return NextResponse.json({ error: 'Cancellation date and time (cancelAt) is required.' }, { status: 400 });
      }

      const res = await scheduleAutoCancel({
        billId: targetBill._id.toString(),
        cancelAt,
        reasonCode: reasonCode || '2',
        remarks: remarks || 'Automated cancellation scheduled by user',
      });

      return NextResponse.json({
        success: true,
        message: res.message,
        scheduledAt: res.scheduledAt,
        billId: targetBill._id,
        ewaybill_no: targetBill.eWayBillNo,
      });
    }

    // -------------------------------------------------------------
    // Action 2: Schedule Validity Extension
    // -------------------------------------------------------------
    if (action === 'schedule_extend') {
      if (!rights.canExtend) {
        return NextResponse.json({ error: 'Permission denied: Extend E-Way right required.' }, { status: 403 });
      }
      if (!extendAt) {
        return NextResponse.json({ error: 'Validity extension date and time (extendAt) is required.' }, { status: 400 });
      }

      const res = await scheduleAutoExtend({
        billId: targetBill._id.toString(),
        extendAt,
        remainingDistance: Number(remainingDistance) || 100,
        reasonCode: Number(reasonCode) || 4,
        remarks: remarks || 'Validity extension scheduled by user',
        vehicleNo: vehicleNo || targetBill.vehicleNumber,
      });

      return NextResponse.json({
        success: true,
        message: res.message,
        scheduledAt: res.scheduledAt,
        billId: targetBill._id,
        ewaybill_no: targetBill.eWayBillNo,
      });
    }

    // -------------------------------------------------------------
    // Action 3: Cancel Scheduled Timer
    // -------------------------------------------------------------
    if (action === 'cancel_schedule') {
      const type = body.scheduleType || 'all'; // 'cancel', 'extend', or 'all'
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
        message: `Scheduled automation timer removed for E-Way Bill ${targetBill.eWayBillNo || targetBill.billNumber}.`,
      });
    }

    // -------------------------------------------------------------
    // Action 4: Run Due Automations Now
    // -------------------------------------------------------------
    if (action === 'run_now') {
      const runResult = await runPendingEwayAutomations();
      return NextResponse.json({
        success: true,
        message: `AI Agent executed due automations: ${runResult.cancelledCount} cancelled, ${runResult.extendedCount} extended.`,
        execution: runResult,
      });
    }

    return NextResponse.json({ error: 'Invalid action provided.' }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Internal server error in automation agent' }, { status: 500 });
  }
}
