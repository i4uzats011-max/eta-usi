import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser, isDeveloperAuthenticated, isAnyAuthenticated } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import {
  addWhatsappFullAccessNumber,
  getWhatsappFullAccessNumbers,
  removeWhatsappFullAccessNumber,
} from '@/lib/whatsappAccessRegistry';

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
  const numbers = await getWhatsappFullAccessNumbers(true);
  return NextResponse.json({
    success: true,
    appliesToAllWhatsappLogins: true,
    noPrivacyRestrictions: true,
    numbers,
  });
}

export async function POST(req: NextRequest) {
  const auth = requireDeveloper(req);
  if (!auth.ok) return auth.res;

  try {
    await connectToDatabase().catch(() => {});
    const body = await req.json().catch(() => ({}));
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
