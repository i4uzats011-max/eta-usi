import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminToken, getAdminTokenFromRequest, getAdminCookieOptions } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/restore
 * Verifies a persisted JWT token (from localStorage / Capacitor Preferences)
 * and re-attaches the persistent 30-day httpOnly `admin_token` cookie so
 * closing a browser tab or restarting the browser never logs the user out.
 */
export async function POST(req: NextRequest) {
  try {
    let token = getAdminTokenFromRequest(req);
    if (!token) {
      const body = await req.json().catch(() => ({}));
      if (typeof body?.token === 'string' && body.token.trim()) {
        token = body.token.trim();
      }
    }

    if (!token) {
      return NextResponse.json({ authenticated: false }, { status: 401 });
    }

    const payload = verifyAdminToken(token);
    if (!payload) {
      return NextResponse.json({ authenticated: false }, { status: 401 });
    }

    const isDev = payload.role === 'developer';
    const hasAdminGrant = isDev ? true : Boolean(payload.adminAccessGranted);

    const response = NextResponse.json({
      authenticated: true,
      role: payload.role || 'staff',
      username: payload.username || null,
      name: payload.name || null,
      userId: payload.userId || null,
      adminAccessGranted: hasAdminGrant,
    });

    response.cookies.set('admin_token', token, getAdminCookieOptions(req));

    return response;
  } catch {
    return NextResponse.json({ authenticated: false }, { status: 401 });
  }
}
