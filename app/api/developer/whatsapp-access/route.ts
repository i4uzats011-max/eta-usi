import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser, isDeveloperAuthenticated, isAnyAuthenticated } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import {
  addWhatsappFullAccessNumber,
  getWhatsappFullAccessNumbers,
  removeWhatsappFullAccessNumber,
} from '@/lib/whatsappAccessRegistry';
import { decideStaffVipApproval, getStaffApprovalQueue } from '@/lib/whatsappGroupIntelligence';

export const dynamic = 'force-dynamic';

function requireDeveloper(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return { ok: false as const, res: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  }
  if (!isDeveloperAuthenticated(req)) {
    return {
      ok: false as const,
      res: NextResponse.json({ error: 'Developer Tab access strictly required.' }, { status: 403 }),
    };
  }
  return { ok: true as const, user: getAuthenticatedUser(req) };
}

export async function GET(req: NextRequest) {
  const auth = requireDeveloper(req);
  if (!auth.ok) return auth.res;

  await connectToDatabase().catch(() => {});
  const [numbers, staffQueue] = await Promise.all([
    getWhatsappFullAccessNumbers(true),
    getStaffApprovalQueue().catch(() => null),
  ]);
  return NextResponse.json({
    success: true,
    appliesToAllWhatsappLogins: true,
    noPrivacyRestrictions: true,
    numbers,
    staffApprovalQueue: staffQueue,
  });
}

export async function POST(req: NextRequest) {
  const auth = requireDeveloper(req);
  if (!auth.ok) return auth.res;

  try {
    await connectToDatabase().catch(() => {});
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || '').trim();
    if (action === 'approve_staff_vip' || action === 'reject_staff_vip') {
      const decRes = await decideStaffVipApproval({
        participantKey: String(body?.participantKey || body?.phone || ''),
        phone: body?.phone ? String(body.phone) : undefined,
        decision: action === 'approve_staff_vip' ? 'approve' : 'reject',
        decidedBy: auth.user.username || 'developer',
      });
      const numbers = await getWhatsappFullAccessNumbers(true);
      if (!decRes.ok) {
        return NextResponse.json(
          { success: false, error: decRes.error, numbers, staffApprovalQueue: decRes.queue },
          { status: 400 },
        );
      }
      return NextResponse.json({
        success: true,
        entry: decRes.entry,
        numbers,
        staffApprovalQueue: decRes.queue,
      });
    }

    const phone = String(body?.phone || '').trim();
    const label = String(body?.label || '').trim();

    const result = await addWhatsappFullAccessNumber({
      phone,
      label,
      addedBy: auth.user.username || 'developer',
    });
    if (!result.ok) {
      return NextResponse.json({ success: false, error: result.error, numbers: result.numbers }, { status: 400 });
    }
    return NextResponse.json({
      success: true,
      alreadyExists: Boolean(result.alreadyExists),
      entry: result.entry,
      numbers: result.numbers,
    });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Failed to add full-access number' },
      { status: 500 },
    );
  }
}

export async function DELETE(req: NextRequest) {
  const auth = requireDeveloper(req);
  if (!auth.ok) return auth.res;

  try {
    await connectToDatabase().catch(() => {});
    const body = await req.json().catch(() => ({}));
    const phone = String(body?.phone || req.nextUrl.searchParams.get('phone') || '').trim();

    const result = await removeWhatsappFullAccessNumber(phone);
    if (!result.ok) {
      return NextResponse.json({ success: false, error: result.error, numbers: result.numbers }, { status: 400 });
    }
    return NextResponse.json({
      success: true,
      removed: result.removed,
      numbers: result.numbers,
    });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Failed to remove full-access number' },
      { status: 500 },
    );
  }
}
