import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import User from '@/models/User';
import { getAdminTokenFromRequest, verifyAdminToken, isDeveloperAuthenticated, getAuthenticatedUser } from '@/lib/auth';
import { recordEditLog } from '@/lib/auditLog';
import RoleCredential from '@/models/RoleCredential';
import { hashPassword } from '@/lib/passwordManager';
import { UserRole } from '@/lib/auth';

export const dynamic = 'force-dynamic';

// Seed default users if DB has no records for them yet
async function ensureDefaultUsers() {
  const defaultAccounts: { role: UserRole; username: string; name: string; defaultPass: string }[] = [
    {
      role: 'developer',
      username: 'developer',
      name: 'Lead Developer',
      defaultPass: process.env.DEV_ADMIN_PASSWORD || process.env.DEVELOPER_PASSWORD || 'Hello$1256',
    },
    {
      role: 'admin',
      username: 'admin',
      name: 'Super Admin',
      defaultPass: process.env.ADMIN_PASSWORD || 'Afsana1234',
    },
    {
      role: 'staff',
      username: 'staff',
      name: 'Internal Employee',
      defaultPass: process.env.EADMIN_PASSWORD || process.env.STAFF_PASSWORD || 'Afsana4321',
    },
    {
      role: 'biller',
      username: 'biller',
      name: 'Biller',
      defaultPass: process.env.BILLER_PASSWORD || 'biller123',
    },
    {
      role: 'dispatcher',
      username: 'dispatcher',
      name: 'Dispatcher',
      defaultPass: process.env.DISPATCHER_PASSWORD || 'dispatch123',
    },
    {
      role: 'sales_head',
      username: 'saleshead',
      name: 'Sales Head',
      defaultPass: process.env.SALES_HEAD_PASSWORD || 'saleshead123',
    },
    {
      role: 'operations_head',
      username: 'operationshead',
      name: 'Operations Head',
      defaultPass: process.env.OPERATIONS_HEAD_PASSWORD || 'opshead123',
    },
    {
      role: 'clearance_user',
      username: 'clearance',
      name: 'Clearance User',
      defaultPass: process.env.CLEARANCE_USER_PASSWORD || 'clearance123',
    },
    {
      role: 'accountant',
      username: 'accountant',
      name: 'Accountant',
      defaultPass: process.env.ACCOUNTANT_PASSWORD || 'account123',
    },
  ];

  for (const acc of defaultAccounts) {
    const existing = await User.findOne({ username: acc.username });
    if (!existing) {
      const cred = await RoleCredential.findOne({ role: acc.role }).lean();
      const passwordHash = cred?.passwordHash || hashPassword(acc.defaultPass);
      await User.create({
        username: acc.username,
        name: acc.name,
        passwordHash,
        role: acc.role,
        isActive: true,
        createdBy: 'system',
      });
    }
  }
}

// 1. GET: List all users
export async function GET(req: NextRequest) {
  try {
    if (!isDeveloperAuthenticated(req)) {
      return NextResponse.json(
        { error: 'Unauthorized. Developer access required. Only the Developer can access user management.' },
        { status: 401 }
      );
    }

    await connectToDatabase();
    await ensureDefaultUsers();

    const users = await User.find({})
      .select('-passwordHash')
      .sort({ createdAt: -1 })
      .lean();

    return NextResponse.json({
      success: true,
      users,
    });
  } catch (error: any) {
    console.error('Error fetching users:', error);
    return NextResponse.json(
      { error: error?.message || 'Server error' },
      { status: 500 }
    );
  }
}

// 2. POST: Create a new user
export async function POST(req: NextRequest) {
  try {
    if (!isDeveloperAuthenticated(req)) {
      return NextResponse.json(
        { error: 'Unauthorized. Developer Admin access required.' },
        { status: 401 }
      );
    }

    const token = getAdminTokenFromRequest(req);
    const payload = token ? verifyAdminToken(token) : null;
    const creator = payload?.username || payload?.role || 'developer';

    const body = await req.json();
    const { username, name, password, role } = body;

    // Validation
    if (!username || typeof username !== 'string' || username.trim().length < 3) {
      return NextResponse.json(
        { error: 'Username must be at least 3 characters long.' },
        { status: 400 }
      );
    }

    const cleanUsername = username.trim().toLowerCase();
    const validUsernameRegex = /^[a-zA-Z0-9_.-]+$/;
    if (!validUsernameRegex.test(cleanUsername)) {
      return NextResponse.json(
        { error: 'Username can only contain letters, numbers, underscores, dashes, and periods.' },
        { status: 400 }
      );
    }

    if (!password || typeof password !== 'string' || password.trim().length < 4) {
      return NextResponse.json(
        { error: 'Password must be at least 4 characters long.' },
        { status: 400 }
      );
    }

    const allowedRoles: UserRole[] = ['admin', 'staff', 'biller', 'dispatcher', 'developer', 'sales_head', 'sales_person', 'operations_head', 'clearance_user', 'accountant'];
    if (!role || !allowedRoles.includes(role)) {
      return NextResponse.json(
        { error: `Invalid role "${role}". Must be one of: ${allowedRoles.join(', ')}` },
        { status: 400 }
      );
    }

    await connectToDatabase();

    // Check uniqueness
    const existing = await User.findOne({ username: cleanUsername });
    if (existing) {
      return NextResponse.json(
        { error: `Username "${cleanUsername}" is already taken. Please choose another.` },
        { status: 400 }
      );
    }

    const hashedPassword = hashPassword(password.trim());

    const adminAccessGranted = body.adminAccessGranted !== undefined ? Boolean(body.adminAccessGranted) : (role === 'developer');
    const ewayAccessGranted =
      body.ewayAccessGranted !== undefined
        ? Boolean(body.ewayAccessGranted)
        : role === 'developer' || role === 'biller';
    const ewayPerms = body.ewayPermissions || {};
    const newUser = await User.create({
      username: cleanUsername,
      name: (name || '').trim(),
      passwordHash: hashedPassword,
      role,
      isActive: true,
      adminAccessGranted,
      adminAccessGrantedBy: adminAccessGranted ? creator : '',
      adminAccessGrantedAt: adminAccessGranted ? new Date() : null,
      ewayAccessGranted,
      ewayPermissions: {
        canGenerate: ewayPerms.canGenerate !== undefined ? Boolean(ewayPerms.canGenerate) : ewayAccessGranted,
        canTest: ewayPerms.canTest !== undefined ? Boolean(ewayPerms.canTest) : ewayAccessGranted,
        canExtend: ewayPerms.canExtend !== undefined ? Boolean(ewayPerms.canExtend) : ewayAccessGranted,
        canCancel: ewayPerms.canCancel !== undefined ? Boolean(ewayPerms.canCancel) : ewayAccessGranted,
        canManage: ewayPerms.canManage !== undefined ? Boolean(ewayPerms.canManage) : ewayAccessGranted,
      },
      ewayAccessGrantedBy: ewayAccessGranted ? creator : '',
      ewayAccessGrantedAt: ewayAccessGranted ? new Date() : null,
      createdBy: creator,
    });

    const userObj = newUser.toObject();
    delete (userObj as any).passwordHash;

    await recordEditLog(req, {
      action: 'CREATE',
      entityType: 'User',
      entityId: String(newUser._id),
      description: `Created user account '${cleanUsername}' (Role: ${role})`,
      details: { username: cleanUsername, role, name },
    });

    return NextResponse.json(
      {
        success: true,
        message: `User "${cleanUsername}" created successfully with role "${role}"!`,
        user: userObj,
      },
      { status: 201 }
    );
  } catch (error: any) {
    console.error('Error creating user:', error);
    return NextResponse.json(
      { error: error?.message || 'Server error' },
      { status: 500 }
    );
  }
}

// 3. PUT: Update user (role, name, active status)
export async function PUT(req: NextRequest) {
  try {
    if (!isDeveloperAuthenticated(req)) {
      return NextResponse.json(
        { error: 'Unauthorized. Developer Admin access required.' },
        { status: 401 }
      );
    }

    const token = getAdminTokenFromRequest(req);
    const payload = token ? verifyAdminToken(token) : null;

    const body = await req.json();
    const { userId, role, name, isActive } = body;

    if (!userId) {
      return NextResponse.json({ error: 'User ID is required.' }, { status: 400 });
    }

    await connectToDatabase();
    const user = await User.findById(userId);
    if (!user) {
      return NextResponse.json({ error: 'User not found.' }, { status: 404 });
    }

    // Role assignment
    if (role !== undefined) {
      const allowedRoles: UserRole[] = ['admin', 'staff', 'biller', 'dispatcher', 'developer', 'sales_head', 'sales_person', 'operations_head', 'clearance_user', 'accountant'];
      if (!allowedRoles.includes(role)) {
        return NextResponse.json(
          { error: `Invalid role "${role}". Must be one of: ${allowedRoles.join(', ')}` },
          { status: 400 }
        );
      }

      // If demoting a developer, ensure there is at least one other active developer
      if (user.role === 'developer' && role !== 'developer') {
        const otherDevCount = await User.countDocuments({
          _id: { $ne: user._id },
          role: 'developer',
          isActive: true,
        });
        if (otherDevCount === 0) {
          return NextResponse.json(
            { error: 'Cannot change role: There must be at least one active Developer account in the system.' },
            { status: 400 }
          );
        }
      }

      user.role = role;
    }

    // Name update
    if (name !== undefined) {
      user.name = String(name).trim();
    }

    // Active status toggle
    if (isActive !== undefined) {
      const nextActive = Boolean(isActive);

      // Prevent deactivating own account
      if (!nextActive && payload?.userId === user._id.toString()) {
        return NextResponse.json(
          { error: 'You cannot deactivate your own currently active account.' },
          { status: 400 }
        );
      }

      // Prevent deactivating the only active developer
      if (!nextActive && user.role === 'developer') {
        const otherDevCount = await User.countDocuments({
          _id: { $ne: user._id },
          role: 'developer',
          isActive: true,
        });
        if (otherDevCount === 0) {
          return NextResponse.json(
            { error: 'Cannot deactivate the only active Developer account in the system.' },
            { status: 400 }
          );
        }
      }

      user.isActive = nextActive;
    }

    const authUser = getAuthenticatedUser(req);

    if (body.adminAccessGranted !== undefined) {
      const isGranted = Boolean(body.adminAccessGranted);
      user.adminAccessGranted = isGranted;
      user.adminAccessGrantedBy = authUser?.username || 'developer';
      user.adminAccessGrantedAt = isGranted ? new Date() : null;
    }
    if (body.ewayAccessGranted !== undefined) {
      const eGranted = Boolean(body.ewayAccessGranted);
      user.ewayAccessGranted = eGranted;
      user.ewayAccessGrantedBy = authUser?.username || 'developer';
      user.ewayAccessGrantedAt = eGranted ? new Date() : null;
      if (eGranted && !body.ewayPermissions) {
        user.ewayPermissions = {
          canGenerate: true,
          canTest: true,
          canExtend: true,
          canCancel: true,
          canManage: true,
        };
      }
    }
    if (body.ewayPermissions && typeof body.ewayPermissions === 'object') {
      const p = body.ewayPermissions;
      user.ewayPermissions = {
        canGenerate: Boolean(p.canGenerate),
        canTest: Boolean(p.canTest),
        canExtend: Boolean(p.canExtend),
        canCancel: Boolean(p.canCancel),
        canManage: Boolean(p.canManage ?? p.canGenerate),
      };
      if (p.canGenerate || p.canTest || p.canExtend || p.canCancel) {
        user.ewayAccessGranted = true;
        user.ewayAccessGrantedBy = authUser?.username || 'developer';
        user.ewayAccessGrantedAt = user.ewayAccessGrantedAt || new Date();
      }
    }
    user.lastModifiedBy = authUser.username;
    user.lastModifiedByRole = authUser.role;

    await user.save();

    const userObj = user.toObject();
    delete (userObj as any).passwordHash;

    await recordEditLog(req, {
      action: 'UPDATE',
      entityType: 'User',
      entityId: String(user._id),
      description: `Updated user account '${user.username}' (Role: ${user.role}, Active: ${user.isActive})`,
      details: { username: user.username, role: user.role, name: user.name, isActive: user.isActive },
    });

    return NextResponse.json({
      success: true,
      message: `User "${user.username}" updated successfully!`,
      user: userObj,
    });
  } catch (error: any) {
    console.error('Error updating user:', error);
    return NextResponse.json(
      { error: error?.message || 'Server error' },
      { status: 500 }
    );
  }
}

// 4. DELETE: Delete a user
export async function DELETE(req: NextRequest) {
  try {
    if (!isDeveloperAuthenticated(req)) {
      return NextResponse.json(
        { error: 'Unauthorized. Developer Admin access required.' },
        { status: 401 }
      );
    }

    const token = getAdminTokenFromRequest(req);
    const payload = token ? verifyAdminToken(token) : null;

    const { searchParams } = new URL(req.url);
    const userIdFromQuery = searchParams.get('id');

    let userId = userIdFromQuery;
    if (!userId) {
      try {
        const body = await req.json();
        userId = body.userId;
      } catch {
        // no body
      }
    }

    if (!userId) {
      return NextResponse.json({ error: 'User ID is required to delete.' }, { status: 400 });
    }

    await connectToDatabase();
    const user = await User.findById(userId);
    if (!user) {
      return NextResponse.json({ error: 'User not found.' }, { status: 404 });
    }

    // Prevent deleting own account
    if (payload?.userId === user._id.toString() || payload?.username === user.username) {
      return NextResponse.json(
        { error: 'You cannot delete your own logged-in account.' },
        { status: 400 }
      );
    }

    // Prevent deleting the last developer
    if (user.role === 'developer') {
      const devCount = await User.countDocuments({ role: 'developer' });
      if (devCount <= 1) {
        return NextResponse.json(
          { error: 'Cannot delete the only Developer account in the system.' },
          { status: 400 }
        );
      }
    }

    // Prevent deleting default root role accounts
    const rootUsernames = ['developer', 'admin', 'staff', 'biller', 'dispatcher', 'saleshead'];
    if (rootUsernames.includes(user.username.toLowerCase())) {
      return NextResponse.json(
        { error: `Default system account "${user.username}" cannot be deleted. You can reset its password or deactivate it.` },
        { status: 400 }
      );
    }

    await User.findByIdAndDelete(userId);

    await recordEditLog(req, {
      action: 'DELETE',
      entityType: 'User',
      entityId: String(userId),
      description: `Deleted user account '${user.username}' (${user.role})`,
      details: { username: user.username, role: user.role, userId },
    });

    return NextResponse.json({
      success: true,
      message: `User "${user.username}" has been deleted permanently.`,
      deletedUserId: userId,
    });
  } catch (error: any) {
    console.error('Error deleting user:', error);
    return NextResponse.json(
      { error: error?.message || 'Server error' },
      { status: 500 }
    );
  }
}
