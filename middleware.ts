import { NextRequest, NextResponse } from 'next/server';

const VPS_PUBLIC_ORIGIN = 'https://easyaccountindia.tech';

export function middleware(req: NextRequest) {
  const host = (req.headers.get('x-forwarded-host') || req.headers.get('host') || '')
    .split(':')[0]
    .trim()
    .toLowerCase();

  if (host.endsWith('.vercel.app') && !req.nextUrl.pathname.startsWith('/api/cron/')) {
    const target = new URL(req.nextUrl.pathname + req.nextUrl.search, VPS_PUBLIC_ORIGIN);
    return NextResponse.redirect(target, 307);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/|favicon.ico).*)'],
};
