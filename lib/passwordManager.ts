import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { connectToDatabase } from '@/lib/mongodb';
import RoleCredential from '@/models/RoleCredential';
import { UserRole } from '@/lib/auth';

export const ALL_ROLES: UserRole[] = ['admin', 'developer', 'staff', 'biller', 'dispatcher', 'sales_head', 'sales_person', 'operations_head', 'clearance_user', 'accountant'];

export function getRoleDisplayName(role: UserRole): string {
  switch (role) {
    case 'developer':
      return 'Developer Admin';
    case 'admin':
      return 'Super Admin';
    case 'staff':
      return 'Internal Employee (Staff)';
    case 'biller':
      return 'Biller (बिलर)';
    case 'dispatcher':
      return 'Dispatcher (डिस्पैचर)';
    case 'sales_head':
      return 'Sales Head (सेल्स हेड)';
    case 'sales_person':
      return 'Sales Executive (सेल्स पर्सन)';
    case 'operations_head':
      return 'Operations Head (ऑपरेशन हेड)';
    case 'clearance_user':
      return 'Clearance User (PL/CI & Loading)';
    case 'accountant':
      return 'Accountant (अकाउंटेंट)';
    default:
      return role;
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 1000, 64, 'sha512').toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  if (!stored || !password) return false;
  if (stored.includes(':')) {
    const [salt, originalHash] = stored.split(':');
    const hash = crypto.pbkdf2Sync(password, salt, 1000, 64, 'sha512').toString('hex');
    const hashBuf = Buffer.from(hash, 'utf8');
    const origBuf = Buffer.from(originalHash, 'utf8');
    if (hashBuf.length !== origBuf.length) return false;
    return crypto.timingSafeEqual(hashBuf, origBuf);
  }
  // Direct match for legacy / plain stored passwords with constant-time comparison
  const passBuf = Buffer.from(password, 'utf8');
  const storedBuf = Buffer.from(stored, 'utf8');
  if (passBuf.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(passBuf, storedBuf);
}

export function isDefaultRolePassword(role: UserRole, candidate: string): boolean {
  switch (role) {
    case 'developer':
      if (candidate === 'developer2026') return false;
      return (
        candidate === (process.env.DEV_ADMIN_PASSWORD || '') ||
        candidate === (process.env.DEVELOPER_PASSWORD || '') ||
        candidate === 'Hello$1256'
      );
    case 'admin':
      return (
        candidate === (process.env.ADMIN_PASSWORD || '') ||
        candidate === 'Afsana1234'
      );
    case 'staff':
      return (
        candidate === (process.env.EADMIN_PASSWORD || '') ||
        candidate === (process.env.STAFF_PASSWORD || '') ||
        candidate === (process.env.ADMIN2_PASSWORD || '') ||
        candidate === 'Afsana4321'
      );
    case 'biller':
      return (
        candidate === (process.env.BILLER_PASSWORD || '') ||
        candidate === 'biller123'
      );
    case 'dispatcher':
      return (
        candidate === (process.env.DISPATCHER_PASSWORD || '') ||
        candidate === 'dispatch123'
      );
    case 'sales_head':
      return (
        candidate === (process.env.SALES_HEAD_PASSWORD || '') ||
        candidate === 'saleshead123'
      );
    case 'sales_person':
      return (
        candidate === (process.env.SALES_PERSON_PASSWORD || '') ||
        candidate === 'sales123'
      );
    case 'operations_head':
      return (
        candidate === (process.env.OPERATIONS_HEAD_PASSWORD || '') ||
        candidate === 'opshead123' ||
        candidate === 'operations123'
      );
    case 'clearance_user':
      return (
        candidate === (process.env.CLEARANCE_USER_PASSWORD || '') ||
        candidate === 'clearance123'
      );
    case 'accountant':
      return (
        candidate === (process.env.ACCOUNTANT_PASSWORD || '') ||
        candidate === 'account123'
      );
    default:
      return false;
  }
}

export async function verifyRolePassword(role: UserRole, candidatePassword: string): Promise<boolean> {
  if (!candidatePassword) return false;

  try {
    await connectToDatabase();
    const cred = await RoleCredential.findOne({ role }).lean();
    if (cred && cred.passwordHash) {
      return verifyPassword(candidatePassword, cred.passwordHash);
    }
  } catch (err) {
    console.warn(`[passwordManager] DB lookup failed for role ${role}, falling back to env:`, err);
  }

  // Fallback to default environment variable or preset passwords
  return isDefaultRolePassword(role, candidatePassword);
}

export function updateEnvPassword(role: UserRole, newPassword: string): void {
  const roleEnvMap: Record<UserRole, string[]> = {
    developer: ['DEV_ADMIN_PASSWORD', 'DEVELOPER_PASSWORD'],
    admin: ['ADMIN_PASSWORD'],
    staff: ['EADMIN_PASSWORD', 'STAFF_PASSWORD', 'ADMIN2_PASSWORD'],
    biller: ['BILLER_PASSWORD'],
    dispatcher: ['DISPATCHER_PASSWORD'],
    sales_head: ['SALES_HEAD_PASSWORD'],
    sales_person: ['SALES_PERSON_PASSWORD'],
    operations_head: ['OPERATIONS_HEAD_PASSWORD'],
    clearance_user: ['CLEARANCE_USER_PASSWORD'],
    accountant: ['ACCOUNTANT_PASSWORD'],
  };

  const keys = roleEnvMap[role] || [];
  if (keys.length === 0) return;

  // 1. Update in-memory process.env
  keys.forEach((k) => {
    process.env[k] = newPassword;
  });

  // 2. Update files on disk: .env and .env.local
  const filesToUpdate = ['.env', '.env.local'];
  const projectRoot = process.cwd();

  for (const fileName of filesToUpdate) {
    const filePath = path.join(projectRoot, fileName);
    if (!fs.existsSync(filePath)) continue;

    try {
      let content = fs.readFileSync(filePath, 'utf-8');
      let changed = false;

      for (const key of keys) {
        const regex = new RegExp(`^${key}=.*$`, 'm');
        if (regex.test(content)) {
          content = content.replace(regex, `${key}=${newPassword}`);
          changed = true;
        }
      }

      // If primary key wasn't found in file, append it
      const primaryKey = keys[0];
      const primaryRegex = new RegExp(`^${primaryKey}=.*$`, 'm');
      if (!primaryRegex.test(content)) {
        content += (content.endsWith('\n') ? '' : '\n') + `${primaryKey}=${newPassword}\n`;
        changed = true;
      }

      if (changed) {
        fs.writeFileSync(filePath, content, 'utf-8');
      }
    } catch (err) {
      console.warn(`[updateEnvPassword] Could not update ${fileName}:`, err);
    }
  }
}

export async function setRolePassword(
  role: UserRole,
  newPassword: string,
  updatedBy: string
): Promise<void> {
  if (!newPassword || newPassword.length < 4) {
    throw new Error('Password must be at least 4 characters long.');
  }

  await connectToDatabase();
  const passwordHash = hashPassword(newPassword);
  const roleName = getRoleDisplayName(role);

  await RoleCredential.findOneAndUpdate(
    { role },
    {
      role,
      passwordHash,
      roleName,
      updatedBy,
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  // Synchronize new password to .env and .env.local on disk
  try {
    updateEnvPassword(role, newPassword);
  } catch (envErr) {
    console.warn('[setRolePassword] Could not update .env password:', envErr);
  }
}

export interface RoleStatusItem {
  role: UserRole;
  roleName: string;
  isCustom: boolean;
  updatedAt?: string | null;
  updatedBy?: string | null;
}

export async function getAllRolesStatus(): Promise<RoleStatusItem[]> {
  try {
    await connectToDatabase();
    const creds = await RoleCredential.find().lean();
    const credMap = new Map<string, any>();
    creds.forEach((c) => credMap.set(c.role, c));

    return ALL_ROLES.map((role) => {
      const found = credMap.get(role);
      return {
        role,
        roleName: getRoleDisplayName(role),
        isCustom: !!found,
        updatedAt: found?.updatedAt ? new Date(found.updatedAt).toISOString() : null,
        updatedBy: found?.updatedBy || null,
      };
    });
  } catch (err) {
    console.error('[passwordManager] Error getting roles status:', err);
    return ALL_ROLES.map((role) => ({
      role,
      roleName: getRoleDisplayName(role),
      isCustom: false,
      updatedAt: null,
      updatedBy: null,
    }));
  }
}
