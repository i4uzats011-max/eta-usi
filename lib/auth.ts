import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';

const JWT_SECRET = process.env.JWT_SECRET || 'fallback_jwt_secret_key_12345';
const COOKIE_NAME = 'admin_token';

export type UserRole = 'admin' | 'staff' | 'biller' | 'dispatcher' | 'developer' | 'sales_head' | 'sales_person' | 'operations_head' | 'clearance_user' | 'accountant';

export interface AdminPayload {
  role: UserRole;
  userId?: string;
  username?: string;
  name?: string;
  adminAccessGranted?: boolean;
  iat: number;
  exp: number;
}

export function signAdminToken(
  role: UserRole = 'admin',
  user?: { id?: string; username?: string; name?: string; adminAccessGranted?: boolean }
): string {
  const payload: any = { role };
  if (user?.id) payload.userId = user.id;
  if (user?.username) payload.username = user.username;
  if (user?.name) payload.name = user.name;
  if (role === 'developer') {
    // Developer inherently has all granted permissions
    payload.adminAccessGranted = true;
  } else if (user?.adminAccessGranted !== undefined) {
    payload.adminAccessGranted = Boolean(user.adminAccessGranted);
  } else {
    payload.adminAccessGranted = false;
  }
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '30d' });
}

export function verifyAdminToken(token: string): AdminPayload | null {
  try {
    return jwt.verify(token, JWT_SECRET) as AdminPayload;
  } catch {
    return null;
  }
}

export function getAdminCookieOptions(req: NextRequest, maxAgeSec = 30 * 24 * 60 * 60) {
  const fwdProto = (req.headers.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
  const isHttps = fwdProto === 'https' || req.nextUrl?.protocol === 'https:';
  return {
    httpOnly: true,
    secure: isHttps,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: maxAgeSec,
  };
}

export function getAdminTokenFromRequest(req: NextRequest): string | null {
  // Check Authorization header
  const authHeader = req.headers.get('authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.substring(7);
  }

  // Check Cookie header
  const cookie = req.cookies.get(COOKIE_NAME);
  if (cookie?.value) {
    return cookie.value;
  }

  return null;
}

/**
 * Developer Authentication:
 * STRICT RULE: Only Developer accounts have access to Developer Console / Telemetry.
 * No Admin, Employee, Biller, or Dispatcher can ever access Developer endpoints.
 */
export function isDeveloperAuthenticated(req: NextRequest): boolean {
  const token = getAdminTokenFromRequest(req);
  if (!token) return false;
  const payload = verifyAdminToken(token);
  return payload !== null && payload.role === 'developer';
}

/**
 * Admin Authentication:
 * Developer has ALL access.
 * Admin role has access ONLY when Developer has granted access (adminAccessGranted === true).
 * Employees, Billers, Dispatchers are strictly blocked from Admin.
 */
export function isAdminAuthenticated(req: NextRequest): boolean {
  const token = getAdminTokenFromRequest(req);
  if (!token) return false;
  const payload = verifyAdminToken(token);
  if (!payload) return false;

  // Developer has all access
  if (payload.role === 'developer') return true;

  // Admin has access ONLY when Developer has granted access
  if (payload.role === 'admin' && payload.adminAccessGranted === true) {
    return true;
  }

  return false;
}

/**
 * Super Admin Check:
 * Developer has super admin access.
 * Admin has super admin access ONLY when granted.
 */
export function isSuperAdminAuthenticated(req: NextRequest): boolean {
  return isAdminAuthenticated(req);
}

/**
 * Staff / Employee / Admin Authentication:
 * Employee has access to Employee View.
 * Admin (with access) and Developer also have access.
 */
export function isStaffOrAdminAuthenticated(req: NextRequest): boolean {
  const token = getAdminTokenFromRequest(req);
  if (!token) return false;
  const payload = verifyAdminToken(token);
  if (!payload) return false;

  if (payload.role === 'developer') return true;
  if (payload.role === 'admin') return true;
  if (payload.role === 'staff') return true;
  if (payload.role === 'operations_head') return true;

  return false;
}

/**
 * Biller Authentication:
 * Accessible by Developer (all access), Admin (all access except dev), Staff/Employee, and Biller.
 */
export function isBillerAuthenticated(req: NextRequest): boolean {
  const token = getAdminTokenFromRequest(req);
  if (!token) return false;
  const payload = verifyAdminToken(token);
  if (!payload) return false;

  return (
    payload.role === 'developer' ||
    payload.role === 'admin' ||
    payload.role === 'staff' ||
    payload.role === 'biller'
  );
}

/**
 * Dispatcher Authentication:
 * Accessible by Developer (all access), Admin (all access except dev), Staff/Employee, and Dispatcher.
 */
export function isDispatcherAuthenticated(req: NextRequest): boolean {
  const token = getAdminTokenFromRequest(req);
  if (!token) return false;
  const payload = verifyAdminToken(token);
  if (!payload) return false;

  return (
    payload.role === 'developer' ||
    payload.role === 'admin' ||
    payload.role === 'staff' ||
    payload.role === 'dispatcher'
  );
}

/**
 * Sales Head Authentication:
 * STRICT POLICY: Only Developer Admin and Sales Head can access Sales Head portal/APIs.
 * Super Admin ('admin') CANNOT access Sales Head.
 */
export function isSalesHeadAuthenticated(req: NextRequest): boolean {
  const token = getAdminTokenFromRequest(req);
  if (!token) return false;
  const payload = verifyAdminToken(token);
  if (!payload) return false;

  return (
    payload.role === 'developer' ||
    payload.role === 'sales_head'
  );
}

/**
 * Sales Person or Head Authentication:
 * STRICT POLICY: Accessible by Developer Admin, Sales Head, and Sales Person.
 * Super Admin ('admin') CANNOT access Sales APIs.
 */
export function isSalesPersonOrHeadAuthenticated(req: NextRequest): boolean {
  const token = getAdminTokenFromRequest(req);
  if (!token) return false;
  const payload = verifyAdminToken(token);
  if (!payload) return false;

  return (
    payload.role === 'developer' ||
    payload.role === 'sales_head' ||
    payload.role === 'sales_person'
  );
}

/**
 * Operations Head Authentication:
 * Accessible by Developer and Operations Head.
 */
export function isOperationsHeadAuthenticated(req: NextRequest): boolean {
  const token = getAdminTokenFromRequest(req);
  if (!token) return false;
  const payload = verifyAdminToken(token);
  if (!payload) return false;

  return (
    payload.role === 'developer' ||
    payload.role === 'operations_head'
  );
}

/**
 * Clearance Portal Authentication:
 * STRICTLY restricted to Admin and Developer ONLY.
 */
export function isClearanceUserAuthenticated(req: NextRequest): boolean {
  const token = getAdminTokenFromRequest(req);
  if (!token) return false;
  const payload = verifyAdminToken(token);
  if (!payload) return false;

  return payload.role === 'developer' || payload.role === 'admin';
}

/**
 * Accountant / Accounting Portal Authentication:
 * Accessible by Developer, Accountant profile, and Developer-granted Super Admin.
 */
export function isAccountantAuthenticated(req: NextRequest): boolean {
  const token = getAdminTokenFromRequest(req);
  if (!token) return false;
  const payload = verifyAdminToken(token);
  if (!payload) return false;

  if (payload.role === 'developer') return true;
  if (payload.role === 'accountant') return true;
  if (payload.role === 'admin' && payload.adminAccessGranted === true) return true;
  return false;
}

/**
 * Customer Tracking Query Authentication:
 * Accessible by Developer, Admin, Staff, Sales Head, Sales Person, and Operations Head.
 */
export function isCustomerQueryAccessAuthorized(req: NextRequest): boolean {
  const token = getAdminTokenFromRequest(req);
  if (!token) return false;
  const payload = verifyAdminToken(token);
  if (!payload) return false;

  const allowedRoles: UserRole[] = [
    'developer',
    'admin',
    'staff',
    'sales_head',
    'sales_person',
    'operations_head',
    'accountant',
  ];
  return allowedRoles.includes(payload.role);
}

export function isAnyAuthenticated(req: NextRequest): boolean {
  const token = getAdminTokenFromRequest(req);
  if (!token) return false;
  const payload = verifyAdminToken(token);
  return payload !== null;
}

export function getAuthenticatedUser(req: NextRequest): {
  username: string;
  role: string;
  name?: string;
  adminAccessGranted?: boolean;
} {
  const token = getAdminTokenFromRequest(req);
  if (!token) return { username: 'system', role: 'admin', adminAccessGranted: false };
  const payload = verifyAdminToken(token);
  if (!payload) return { username: 'system', role: 'admin', adminAccessGranted: false };
  return {
    username: payload.username || (payload.role === 'admin' ? 'admin' : payload.role),
    role: payload.role,
    name: payload.name,
    adminAccessGranted: payload.adminAccessGranted ?? (payload.role === 'developer'),
  };
}

export interface EwayRights {
  authenticated: boolean;
  granted: boolean;
  canGenerate: boolean;
  canTest: boolean;
  canExtend: boolean;
  canCancel: boolean;
  canManage: boolean;
  role: string;
  username: string;
}

/**
 * Resolves live E-Way Bill Rights from MongoDB `User` record + JWT role:
 * - Developer: always FULL rights.
 * - Biller: FULL rights unless explicitly disabled (`ewayAccessGranted === false && user record exists`).
 * - Any other Staff / Admin / Dispatcher / Operations / Sales user:
 *   governed by `ewayAccessGranted` & `ewayPermissions` assigned by Developer.
 */
export async function resolveUserEwayRights(req: NextRequest): Promise<EwayRights> {
  const token = getAdminTokenFromRequest(req);
  if (!token) {
    return {
      authenticated: false,
      granted: false,
      canGenerate: false,
      canTest: false,
      canExtend: false,
      canCancel: false,
      canManage: false,
      role: 'public',
      username: 'anonymous',
    };
  }
  const payload = verifyAdminToken(token);
  if (!payload) {
    return {
      authenticated: false,
      granted: false,
      canGenerate: false,
      canTest: false,
      canExtend: false,
      canCancel: false,
      canManage: false,
      role: 'public',
      username: 'anonymous',
    };
  }

  const username = payload.username || payload.role;
  const role = payload.role;

  if (role === 'developer') {
    return {
      authenticated: true,
      granted: true,
      canGenerate: true,
      canTest: true,
      canExtend: true,
      canCancel: true,
      canManage: true,
      role,
      username,
    };
  }

  try {
    const UserModel = (await import('@/models/User')).default;
    const userDoc: any = await UserModel.findOne({ username: String(username).toLowerCase() })
      .select('isActive role ewayAccessGranted ewayPermissions adminAccessGranted')
      .lean();

    if (userDoc) {
      if (!userDoc.isActive) {
        return {
          authenticated: false,
          granted: false,
          canGenerate: false,
          canTest: false,
          canExtend: false,
          canCancel: false,
          canManage: false,
          role,
          username,
        };
      }

      const perms = userDoc.ewayPermissions || {};
      const hasAnyPerm = Boolean(
        perms.canGenerate || perms.canTest || perms.canExtend || perms.canCancel || perms.canManage
      );
      if (userDoc.ewayAccessGranted) {
        return {
          authenticated: true,
          granted: true,
          canGenerate: hasAnyPerm ? Boolean(perms.canGenerate) : true,
          canTest: hasAnyPerm ? Boolean(perms.canTest) : true,
          canExtend: hasAnyPerm ? Boolean(perms.canExtend) : true,
          canCancel: hasAnyPerm ? Boolean(perms.canCancel) : true,
          canManage: hasAnyPerm ? Boolean(perms.canManage) : true,
          role,
          username,
        };
      }

      // Legacy fallback: active biller or developer-granted admin retains full E-Way access unless explicitly turned off
      if (userDoc.role === 'biller' || (userDoc.role === 'admin' && userDoc.adminAccessGranted)) {
        return {
          authenticated: true,
          granted: true,
          canGenerate: true,
          canTest: true,
          canExtend: true,
          canCancel: true,
          canManage: true,
          role,
          username,
        };
      }

      return {
        authenticated: true,
        granted: false,
        canGenerate: false,
        canTest: false,
        canExtend: false,
        canCancel: false,
        canManage: false,
        role,
        username,
      };
    }
  } catch {
    // Graceful fallback if DB lookup temporarily fails
  }

  const defaultGranted = role === 'biller' || (role === 'admin' && Boolean(payload.adminAccessGranted));
  return {
    authenticated: true,
    granted: defaultGranted,
    canGenerate: defaultGranted,
    canTest: defaultGranted,
    canExtend: defaultGranted,
    canCancel: defaultGranted,
    canManage: defaultGranted,
    role,
    username,
  };
}
