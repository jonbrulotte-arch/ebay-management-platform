/**
 * Users, roles, sessions and one-time links. Everything here runs on the server; the web app only
 * handles cookies and forms.
 *
 * Sessions are rows in user_session keyed by the SHA-256 of a random cookie value, so they can be
 * revoked instantly (sign out everywhere, disable a user, password reset) and permissions are read
 * from the role on every request: a role change takes effect on the next page load.
 */
import { and, asc, count, eq, gt, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { appRole, appSetting, appUser, auditEvent, userSession, userToken, type Db } from '@emp/db';
import { hashPassword, hashToken, newToken, passwordProblem, verifyPassword } from './crypto';
import {
  ADMIN_ROLE,
  ALL_PERMISSIONS,
  DEFAULT_ROLES,
  effectivePermissions,
  isPermission,
  type Permission,
} from './permissions';

export const SESSION_IDLE_MS = 12 * 3600_000; // signed out after 12 h without activity
export const SESSION_MAX_MS = 7 * 86_400_000; // and after 7 days regardless
export const LOCK_AFTER_FAILURES = 5;
export const LOCK_MS = 15 * 60_000;
export const INVITE_MS = 7 * 86_400_000;
export const RESET_MS = 60 * 60_000;

/** A problem to show the person (bad input, not allowed). */
export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

export interface CurrentUser {
  id: number;
  email: string;
  name: string;
  roleId: number;
  roleName: string;
  permissions: Set<Permission>;
  sessionId: string;
}

const normEmail = (email: string) => email.trim().toLowerCase();
const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

export async function audit(
  db: Db,
  e: { userId?: number | null; action: string; target?: string | null; details?: unknown },
) {
  await db.insert(auditEvent).values({
    actor: e.userId ? 'user' : 'system',
    userId: e.userId ?? null,
    action: e.action,
    target: e.target ?? null,
    details: e.details ?? null,
  });
}

// -------------------------------------------------------------------------------------------------
// Roles

/** Create the built-in roles if they are missing (idempotent; run at startup). */
/** Permissions that existed before the platform started recording which ones roles have seen. */
const BASELINE_PERMISSIONS = [
  'dashboard.view',
  'payouts.view',
  'payouts.send',
  'payouts.settings',
  'ebay.connect',
  'listings.publish',
  'salsify.writeback',
  'users.manage',
  'roles.manage',
  'backups.manage',
  'audit.view',
];
const KNOWN_PERMISSIONS_KEY = 'roles.known-permissions';

/**
 * Create the built-in roles if missing. When a release adds a permission, give it to the built-in
 * roles whose defaults include it, once; a permission an admin later removes stays removed.
 */
export async function ensureDefaultRoles(db: Db): Promise<void> {
  const created = new Set<string>();
  for (const r of DEFAULT_ROLES) {
    const rows = await db
      .insert(appRole)
      .values({
        name: r.name,
        description: r.description,
        permissions: r.permissions,
        system: true,
      })
      .onConflictDoNothing({ target: appRole.name })
      .returning({ id: appRole.id });
    if (rows.length) created.add(r.name);
  }
  const [row] = await db.select().from(appSetting).where(eq(appSetting.key, KNOWN_PERMISSIONS_KEY));
  const known = new Set<string>(
    Array.isArray(row?.value)
      ? (row.value as string[])
      : created.size === DEFAULT_ROLES.length
        ? ALL_PERMISSIONS
        : BASELINE_PERMISSIONS,
  );
  const added = ALL_PERMISSIONS.filter((p) => !known.has(p));
  if (!added.length && row) return;
  for (const r of DEFAULT_ROLES) {
    if (r.name === ADMIN_ROLE || created.has(r.name)) continue;
    const grant = added.filter((p) => r.permissions.includes(p));
    if (!grant.length) continue;
    const [existing] = await db
      .select()
      .from(appRole)
      .where(and(eq(appRole.name, r.name), eq(appRole.system, true)));
    if (!existing) continue;
    await db
      .update(appRole)
      .set({ permissions: [...new Set([...existing.permissions, ...grant])] })
      .where(eq(appRole.id, existing.id));
  }
  await db
    .insert(appSetting)
    .values({ key: KNOWN_PERMISSIONS_KEY, value: ALL_PERMISSIONS })
    .onConflictDoUpdate({
      target: appSetting.key,
      set: { value: ALL_PERMISSIONS, updatedAt: new Date() },
    });
}

export async function listRoles(db: Db) {
  const rows = await db
    .select({
      id: appRole.id,
      name: appRole.name,
      description: appRole.description,
      permissions: appRole.permissions,
      system: appRole.system,
      users: count(appUser.id),
    })
    .from(appRole)
    .leftJoin(appUser, eq(appUser.roleId, appRole.id))
    .groupBy(appRole.id)
    .orderBy(asc(appRole.id));
  return rows.map((r) => ({ ...r, permissions: [...effectivePermissions(r)] }));
}

function cleanPermissions(perms: string[]): Permission[] {
  return [...new Set(perms.filter(isPermission))];
}

export async function createRole(
  db: Db,
  by: number,
  input: { name: string; description?: string; permissions: string[] },
) {
  const name = input.name.trim();
  if (!name) throw new AuthError('Give the role a name.');
  const [existing] = await db
    .select()
    .from(appRole)
    .where(sql`lower(${appRole.name}) = lower(${name})`);
  if (existing) throw new AuthError(`A role named "${existing.name}" already exists.`);
  const [role] = await db
    .insert(appRole)
    .values({
      name,
      description: input.description?.trim() ?? '',
      permissions: cleanPermissions(input.permissions),
    })
    .returning();
  await audit(db, {
    userId: by,
    action: 'role.created',
    target: name,
    details: { permissions: role!.permissions },
  });
  return role!;
}

export async function updateRole(
  db: Db,
  by: number,
  id: number,
  input: { name?: string; description?: string; permissions?: string[] },
) {
  const [role] = await db.select().from(appRole).where(eq(appRole.id, id));
  if (!role) throw new AuthError('Role not found.');
  if (role.system && input.name !== undefined && input.name.trim() !== role.name) {
    throw new AuthError('Built-in roles cannot be renamed.');
  }
  if (role.system && role.name === ADMIN_ROLE && input.permissions !== undefined) {
    throw new AuthError('The Admin role always has every permission.');
  }
  const name = input.name?.trim() ?? role.name;
  if (!name) throw new AuthError('Give the role a name.');
  const [clash] = await db
    .select()
    .from(appRole)
    .where(and(sql`lower(${appRole.name}) = lower(${name})`, ne(appRole.id, id)));
  if (clash) throw new AuthError(`A role named "${clash.name}" already exists.`);
  const permissions =
    input.permissions !== undefined ? cleanPermissions(input.permissions) : role.permissions;
  await db
    .update(appRole)
    .set({
      name,
      description: input.description?.trim() ?? role.description,
      permissions,
      updatedAt: new Date(),
    })
    .where(eq(appRole.id, id));
  await audit(db, {
    userId: by,
    action: 'role.updated',
    target: name,
    details: { before: role.permissions, after: permissions },
  });
}

export async function deleteRole(db: Db, by: number, id: number) {
  const [role] = await db.select().from(appRole).where(eq(appRole.id, id));
  if (!role) throw new AuthError('Role not found.');
  if (role.system) throw new AuthError('Built-in roles cannot be deleted.');
  const [{ n } = { n: 0 }] = await db
    .select({ n: count() })
    .from(appUser)
    .where(eq(appUser.roleId, id));
  if (n > 0) throw new AuthError(`Move the ${n} user(s) with this role to another role first.`);
  await db.delete(appRole).where(eq(appRole.id, id));
  await audit(db, { userId: by, action: 'role.deleted', target: role.name });
}

async function roleByName(db: Db, name: string) {
  const [r] = await db.select().from(appRole).where(eq(appRole.name, name));
  if (!r) throw new Error(`Role ${name} is missing; ensureDefaultRoles() has not run`);
  return r;
}

// -------------------------------------------------------------------------------------------------
// Users

export async function countUsers(db: Db): Promise<number> {
  const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(appUser);
  return n;
}

export async function listUsers(db: Db) {
  return db
    .select({
      id: appUser.id,
      email: appUser.email,
      name: appUser.name,
      status: appUser.status,
      roleId: appUser.roleId,
      roleName: appRole.name,
      lastLoginAt: appUser.lastLoginAt,
      lockedUntil: appUser.lockedUntil,
      createdAt: appUser.createdAt,
    })
    .from(appUser)
    .innerJoin(appRole, eq(appRole.id, appUser.roleId))
    .orderBy(asc(appUser.email));
}

/** Active users with the Admin role, other than `exceptUserId`. */
async function otherActiveAdmins(db: Db, exceptUserId: number): Promise<number> {
  const [{ n } = { n: 0 }] = await db
    .select({ n: count() })
    .from(appUser)
    .innerJoin(appRole, eq(appRole.id, appUser.roleId))
    .where(
      and(
        eq(appRole.name, ADMIN_ROLE),
        eq(appRole.system, true),
        eq(appUser.status, 'active'),
        ne(appUser.id, exceptUserId),
      ),
    );
  return n;
}

async function isActiveAdmin(db: Db, userId: number): Promise<boolean> {
  const [u] = await db
    .select({ status: appUser.status, role: appRole.name, system: appRole.system })
    .from(appUser)
    .innerJoin(appRole, eq(appRole.id, appUser.roleId))
    .where(eq(appUser.id, userId));
  return !!u && u.status === 'active' && u.system && u.role === ADMIN_ROLE;
}

/**
 * Invite someone (or re-send an invitation): returns the one-time token for the link.
 * `by` is null for the first admin created from the command line.
 */
export async function inviteUser(
  db: Db,
  by: number | null,
  input: { email: string; name?: string; roleId?: number; roleName?: string },
): Promise<{ userId: number; token: string; expiresAt: Date }> {
  const email = normEmail(input.email);
  if (!EMAIL.test(email)) throw new AuthError(`"${input.email}" is not a valid email address.`);
  const roleId = input.roleId ?? (await roleByName(db, input.roleName ?? 'Viewer')).id;
  const [role] = await db.select().from(appRole).where(eq(appRole.id, roleId));
  if (!role) throw new AuthError('Choose a role.');

  let [user] = await db.select().from(appUser).where(eq(appUser.email, email));
  if (user && user.status !== 'invited') {
    throw new AuthError(`${email} already has an account (${user.status}).`);
  }
  if (!user) {
    [user] = await db
      .insert(appUser)
      .values({ email, name: input.name?.trim() ?? '', roleId, status: 'invited' })
      .returning();
  } else {
    await db
      .update(appUser)
      .set({ roleId, name: input.name?.trim() || user.name, updatedAt: new Date() })
      .where(eq(appUser.id, user.id));
  }
  // Only the newest invitation link works.
  await db
    .update(userToken)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(userToken.userId, user!.id),
        eq(userToken.purpose, 'invite'),
        isNull(userToken.usedAt),
      ),
    );
  const { token, hash } = newToken();
  const expiresAt = new Date(Date.now() + INVITE_MS);
  await db.insert(userToken).values({ id: hash, userId: user!.id, purpose: 'invite', expiresAt });
  await audit(db, {
    userId: by,
    action: 'user.invited',
    target: email,
    details: { role: role.name },
  });
  return { userId: user!.id, token, expiresAt };
}

export async function setUserRole(db: Db, by: number, userId: number, roleId: number) {
  const [role] = await db.select().from(appRole).where(eq(appRole.id, roleId));
  if (!role) throw new AuthError('Role not found.');
  if ((await isActiveAdmin(db, userId)) && !(role.system && role.name === ADMIN_ROLE)) {
    if ((await otherActiveAdmins(db, userId)) === 0) {
      throw new AuthError('This is the only active Admin. Make someone else an Admin first.');
    }
  }
  const [u] = await db
    .update(appUser)
    .set({ roleId, updatedAt: new Date() })
    .where(eq(appUser.id, userId))
    .returning({ email: appUser.email });
  if (!u) throw new AuthError('User not found.');
  await audit(db, {
    userId: by,
    action: 'user.role-changed',
    target: u.email,
    details: { role: role.name },
  });
}

export async function setUserDisabled(db: Db, by: number, userId: number, disabled: boolean) {
  const [user] = await db.select().from(appUser).where(eq(appUser.id, userId));
  if (!user) throw new AuthError('User not found.');
  if (disabled) {
    if (userId === by) throw new AuthError('You cannot disable your own account.');
    if ((await isActiveAdmin(db, userId)) && (await otherActiveAdmins(db, userId)) === 0) {
      throw new AuthError('This is the only active Admin.');
    }
  }
  const status = disabled ? 'disabled' : user.passwordHash ? 'active' : 'invited';
  await db.update(appUser).set({ status, updatedAt: new Date() }).where(eq(appUser.id, userId));
  if (disabled) await db.delete(userSession).where(eq(userSession.userId, userId));
  await audit(db, {
    userId: by,
    action: disabled ? 'user.disabled' : 'user.enabled',
    target: user.email,
  });
}

/** Remove an invitation that was never accepted. Accounts that were used are disabled instead. */
export async function deleteInvitedUser(db: Db, by: number, userId: number) {
  const [user] = await db.select().from(appUser).where(eq(appUser.id, userId));
  if (!user) throw new AuthError('User not found.');
  if (user.status !== 'invited' || user.passwordHash) {
    throw new AuthError('Only pending invitations can be deleted; disable the account instead.');
  }
  await db.delete(appUser).where(eq(appUser.id, userId));
  await audit(db, { userId: by, action: 'user.invite-deleted', target: user.email });
}

export async function updateProfile(db: Db, userId: number, input: { name: string }) {
  await db
    .update(appUser)
    .set({ name: input.name.trim(), updatedAt: new Date() })
    .where(eq(appUser.id, userId));
}

export async function revokeSessions(db: Db, userId: number, exceptSessionId?: string) {
  await db
    .delete(userSession)
    .where(
      exceptSessionId
        ? and(eq(userSession.userId, userId), ne(userSession.id, exceptSessionId))
        : eq(userSession.userId, userId),
    );
}

// -------------------------------------------------------------------------------------------------
// Sign-in and sessions

// Verifying against a fixed hash when the email is unknown keeps response times similar.
let dummyHash: Promise<string> | undefined;

export type LoginResult =
  { ok: true; token: string; userId: number } | { ok: false; reason: 'invalid' | 'locked' };

export async function login(
  db: Db,
  input: { email: string; password: string; ip?: string; userAgent?: string },
  now = new Date(),
): Promise<LoginResult> {
  const email = normEmail(input.email);
  const [user] = await db.select().from(appUser).where(eq(appUser.email, email));
  if (!user || user.status !== 'active') {
    await verifyPassword(input.password, await (dummyHash ??= hashPassword('not-a-real-password')));
    return { ok: false, reason: 'invalid' };
  }
  if (user.lockedUntil && user.lockedUntil > now) return { ok: false, reason: 'locked' };

  if (!(await verifyPassword(input.password, user.passwordHash))) {
    const failures = user.failedLogins + 1;
    const lock = failures >= LOCK_AFTER_FAILURES;
    await db
      .update(appUser)
      .set({
        failedLogins: lock ? 0 : failures,
        lockedUntil: lock ? new Date(now.getTime() + LOCK_MS) : user.lockedUntil,
      })
      .where(eq(appUser.id, user.id));
    if (lock) await audit(db, { action: 'user.locked', target: email, details: { ip: input.ip } });
    return { ok: false, reason: lock ? 'locked' : 'invalid' };
  }

  await db
    .update(appUser)
    .set({ failedLogins: 0, lockedUntil: null, lastLoginAt: now })
    .where(eq(appUser.id, user.id));
  const token = await createSession(db, user.id, input, now);
  await audit(db, {
    userId: user.id,
    action: 'user.signed-in',
    target: email,
    details: { ip: input.ip },
  });
  return { ok: true, token, userId: user.id };
}

async function createSession(
  db: Db,
  userId: number,
  meta: { ip?: string; userAgent?: string },
  now = new Date(),
): Promise<string> {
  const { token, hash } = newToken();
  await db.insert(userSession).values({
    id: hash,
    userId,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + SESSION_MAX_MS),
    ip: meta.ip?.slice(0, 100) ?? null,
    userAgent: meta.userAgent?.slice(0, 300) ?? null,
  });
  // Housekeeping: drop this user's expired sessions.
  await db
    .delete(userSession)
    .where(
      and(
        eq(userSession.userId, userId),
        or(
          lt(userSession.expiresAt, now),
          lt(userSession.lastSeenAt, new Date(now.getTime() - SESSION_IDLE_MS)),
        ),
      ),
    );
  return token;
}

/** The signed-in user for a session cookie, with permissions read fresh from their role. */
export async function getSessionUser(
  db: Db,
  token: string | undefined,
  now = new Date(),
): Promise<CurrentUser | null> {
  if (!token) return null;
  const id = hashToken(token);
  const [row] = await db
    .select({
      sessionId: userSession.id,
      lastSeenAt: userSession.lastSeenAt,
      expiresAt: userSession.expiresAt,
      userId: appUser.id,
      email: appUser.email,
      name: appUser.name,
      status: appUser.status,
      roleId: appRole.id,
      roleName: appRole.name,
      roleSystem: appRole.system,
      rolePermissions: appRole.permissions,
    })
    .from(userSession)
    .innerJoin(appUser, eq(appUser.id, userSession.userId))
    .innerJoin(appRole, eq(appRole.id, appUser.roleId))
    .where(and(eq(userSession.id, id), gt(userSession.expiresAt, now)));
  if (!row || row.status !== 'active') return null;
  if (now.getTime() - row.lastSeenAt.getTime() > SESSION_IDLE_MS) {
    await db.delete(userSession).where(eq(userSession.id, id));
    return null;
  }
  if (now.getTime() - row.lastSeenAt.getTime() > 60_000) {
    await db.update(userSession).set({ lastSeenAt: now }).where(eq(userSession.id, id));
  }
  return {
    id: row.userId,
    email: row.email,
    name: row.name,
    roleId: row.roleId,
    roleName: row.roleName,
    permissions: effectivePermissions({
      name: row.roleName,
      system: row.roleSystem,
      permissions: row.rolePermissions,
    }),
    sessionId: row.sessionId,
  };
}

export async function logout(db: Db, token: string | undefined) {
  if (token) await db.delete(userSession).where(eq(userSession.id, hashToken(token)));
}

// -------------------------------------------------------------------------------------------------
// One-time links (invitation and password reset)

export async function lookupToken(
  db: Db,
  token: string,
  purpose: 'invite' | 'reset',
  now = new Date(),
) {
  const [row] = await db
    .select({
      id: userToken.id,
      userId: appUser.id,
      email: appUser.email,
      name: appUser.name,
      status: appUser.status,
    })
    .from(userToken)
    .innerJoin(appUser, eq(appUser.id, userToken.userId))
    .where(
      and(
        eq(userToken.id, hashToken(token)),
        eq(userToken.purpose, purpose),
        isNull(userToken.usedAt),
        gt(userToken.expiresAt, now),
      ),
    );
  if (!row) return null;
  if (purpose === 'invite' && row.status !== 'invited') return null;
  if (purpose === 'reset' && row.status !== 'active') return null;
  return row;
}

/**
 * Accept an invitation or finish a password reset: set the password, activate the account, sign
 * out every other session, and sign this browser in. Returns a new session token.
 */
export async function completeTokenFlow(
  db: Db,
  input: {
    token: string;
    purpose: 'invite' | 'reset';
    password: string;
    name?: string;
    ip?: string;
    userAgent?: string;
  },
  now = new Date(),
): Promise<{ sessionToken: string; userId: number }> {
  const row = await lookupToken(db, input.token, input.purpose, now);
  if (!row) throw new AuthError('This link has expired or was already used. Ask for a new one.');
  const problem = passwordProblem(input.password, row.email);
  if (problem) throw new AuthError(problem);
  if (input.purpose === 'invite' && !(input.name ?? row.name).trim())
    throw new AuthError('Enter your name.');

  const passwordHash = await hashPassword(input.password);
  await db.transaction(async (tx) => {
    await tx.update(userToken).set({ usedAt: now }).where(eq(userToken.id, row.id));
    await tx
      .update(appUser)
      .set({
        passwordHash,
        passwordChangedAt: now,
        status: 'active',
        failedLogins: 0,
        lockedUntil: null,
        lastLoginAt: now,
        ...(input.name?.trim() ? { name: input.name.trim() } : {}),
        updatedAt: now,
      })
      .where(eq(appUser.id, row.userId));
    await tx.delete(userSession).where(eq(userSession.userId, row.userId));
  });
  await audit(db, {
    userId: row.userId,
    action: input.purpose === 'invite' ? 'user.invite-accepted' : 'user.password-reset',
    target: row.email,
  });
  return { sessionToken: await createSession(db, row.userId, input, now), userId: row.userId };
}

/**
 * Start a password reset. Returns the token (to email) for an active account, or undefined; the
 * page shows the same message either way so it doesn't reveal which emails have accounts.
 */
export async function requestPasswordReset(db: Db, email: string, now = new Date()) {
  const [user] = await db
    .select()
    .from(appUser)
    .where(eq(appUser.email, normEmail(email)));
  if (!user || user.status !== 'active') return undefined;
  // At most 3 unexpired reset links per account.
  const [{ n } = { n: 0 }] = await db
    .select({ n: count() })
    .from(userToken)
    .where(
      and(
        eq(userToken.userId, user.id),
        eq(userToken.purpose, 'reset'),
        isNull(userToken.usedAt),
        gt(userToken.expiresAt, now),
      ),
    );
  if (n >= 3) return undefined;
  const { token, hash } = newToken();
  const expiresAt = new Date(now.getTime() + RESET_MS);
  await db.insert(userToken).values({ id: hash, userId: user.id, purpose: 'reset', expiresAt });
  await audit(db, { userId: user.id, action: 'user.reset-requested', target: user.email });
  return { token, email: user.email, name: user.name, expiresAt };
}

/** Admin-initiated reset link (for someone who can't receive email, the admin passes it on). */
export async function adminResetLink(db: Db, by: number, userId: number) {
  const [user] = await db.select().from(appUser).where(eq(appUser.id, userId));
  if (!user || user.status !== 'active')
    throw new AuthError('Only active accounts can reset a password.');
  const { token, hash } = newToken();
  const expiresAt = new Date(Date.now() + RESET_MS * 24);
  await db.insert(userToken).values({ id: hash, userId, purpose: 'reset', expiresAt });
  await audit(db, { userId: by, action: 'user.reset-link-created', target: user.email });
  return { token, email: user.email, name: user.name, expiresAt };
}

export async function changePassword(
  db: Db,
  user: { id: number; sessionId: string },
  current: string,
  next: string,
) {
  const [row] = await db.select().from(appUser).where(eq(appUser.id, user.id));
  if (!row || !(await verifyPassword(current, row.passwordHash))) {
    throw new AuthError('Your current password is not correct.');
  }
  const problem = passwordProblem(next, row.email);
  if (problem) throw new AuthError(problem);
  await db
    .update(appUser)
    .set({
      passwordHash: await hashPassword(next),
      passwordChangedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(appUser.id, user.id));
  await revokeSessions(db, user.id, user.sessionId);
  await audit(db, { userId: user.id, action: 'user.password-changed', target: row.email });
}
