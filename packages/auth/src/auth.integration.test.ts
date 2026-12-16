/** Users, roles and sessions against a real Postgres (set TEST_DATABASE_URL; skipped otherwise). */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appRole, appSetting, appUser, auditEvent, createDb, type Db } from '@emp/db';
import { freshTestDatabase } from '@emp/db/testing';
import {
  AuthError,
  completeTokenFlow,
  countUsers,
  createRole,
  deleteRole,
  ensureDefaultRoles,
  getSessionUser,
  inviteUser,
  listRoles,
  login,
  logout,
  requestPasswordReset,
  SESSION_IDLE_MS,
  setUserDisabled,
  setUserRole,
  updateRole,
  changePassword,
} from './service';

const base = process.env.TEST_DATABASE_URL;
const PW = 'tidy-socket-wrench-42';

describe.skipIf(!base)('auth (integration)', () => {
  let db: Db;
  let close: () => Promise<void>;
  let adminId: number;
  let adminSession: string;

  beforeAll(async () => {
    const url = await freshTestDatabase(base!, 'auth');
    const c = createDb(url, { max: 2 });
    db = c.db;
    close = () => c.sql.end();
    await ensureDefaultRoles(db);
    await ensureDefaultRoles(db); // idempotent
  });
  afterAll(() => close?.());

  it('creates the built-in roles once', async () => {
    const roles = await listRoles(db);
    expect(roles.map((r) => r.name)).toEqual(['Admin', 'Manager', 'Viewer']);
    expect(roles.every((r) => r.system)).toBe(true);
  });

  it('first admin: invite → accept → signed in with all permissions', async () => {
    expect(await countUsers(db)).toBe(0);
    const inv = await inviteUser(db, null, { email: ' Owner@Example.com ', roleName: 'Admin' });
    adminId = inv.userId;
    await expect(login(db, { email: 'owner@example.com', password: PW })).resolves.toMatchObject({
      ok: false,
    });
    await expect(
      completeTokenFlow(db, { token: inv.token, purpose: 'invite', password: 'short' }),
    ).rejects.toThrow(AuthError);
    const done = await completeTokenFlow(db, {
      token: inv.token,
      purpose: 'invite',
      password: PW,
      name: 'Owner',
    });
    adminSession = done.sessionToken;
    const me = await getSessionUser(db, adminSession);
    expect(me).toMatchObject({ email: 'owner@example.com', name: 'Owner', roleName: 'Admin' });
    expect(me!.permissions.has('backups.manage')).toBe(true);
    // The link is single-use.
    await expect(
      completeTokenFlow(db, { token: inv.token, purpose: 'invite', password: PW }),
    ).rejects.toThrow(/expired/);
  });

  it('signs in, rejects wrong passwords, and locks after 5 failures', async () => {
    const ok = await login(db, { email: 'OWNER@example.com', password: PW });
    expect(ok.ok).toBe(true);
    expect((await login(db, { email: 'nobody@example.com', password: PW })).ok).toBe(false);
    for (let i = 0; i < 4; i++) {
      expect(await login(db, { email: 'owner@example.com', password: 'wrong-password-x' })).toEqual(
        { ok: false, reason: 'invalid' },
      );
    }
    expect(await login(db, { email: 'owner@example.com', password: 'wrong-password-x' })).toEqual({
      ok: false,
      reason: 'locked',
    });
    expect(await login(db, { email: 'owner@example.com', password: PW })).toEqual({
      ok: false,
      reason: 'locked',
    });
    await db.update(appUser).set({ lockedUntil: null }).where(eq(appUser.id, adminId));
    expect((await login(db, { email: 'owner@example.com', password: PW })).ok).toBe(true);
  });

  it('expires idle sessions and signs out', async () => {
    const s = await login(db, { email: 'owner@example.com', password: PW });
    if (!s.ok) throw new Error('login failed');
    const later = new Date(Date.now() + SESSION_IDLE_MS + 60_000);
    expect(await getSessionUser(db, s.token, later)).toBeNull();
    const s2 = await login(db, { email: 'owner@example.com', password: PW });
    if (!s2.ok) throw new Error('login failed');
    await logout(db, s2.token);
    expect(await getSessionUser(db, s2.token)).toBeNull();
  });

  it('role changes apply on the next request; custom roles; last admin is protected', async () => {
    const inv = await inviteUser(db, adminId, {
      email: 'books@example.com',
      name: 'Books',
      roleName: 'Viewer',
    });
    const { sessionToken, userId } = await completeTokenFlow(db, {
      token: inv.token,
      purpose: 'invite',
      password: PW,
    });
    expect((await getSessionUser(db, sessionToken))!.permissions.has('payouts.send')).toBe(false);

    const role = await createRole(db, adminId, {
      name: 'Accounting',
      permissions: ['payouts.view', 'payouts.send', 'bogus'],
    });
    expect(role.permissions).toEqual(['payouts.view', 'payouts.send']);
    await setUserRole(db, adminId, userId, role.id);
    const me = await getSessionUser(db, sessionToken);
    expect(me!.roleName).toBe('Accounting');
    expect([...me!.permissions].sort()).toEqual(['payouts.send', 'payouts.view']);

    await expect(deleteRole(db, adminId, role.id)).rejects.toThrow(/Move the 1 user/);
    const [admin] = await db.select().from(appRole).where(eq(appRole.name, 'Admin'));
    await expect(updateRole(db, adminId, admin!.id, { permissions: [] })).rejects.toThrow(
      /every permission/,
    );
    await expect(setUserRole(db, adminId, adminId, role.id)).rejects.toThrow(/only active Admin/);
    await expect(setUserDisabled(db, adminId, adminId, true)).rejects.toThrow(/your own/);

    // Disabling signs the user out immediately.
    await setUserDisabled(db, adminId, userId, true);
    expect(await getSessionUser(db, sessionToken)).toBeNull();
    expect((await login(db, { email: 'books@example.com', password: PW })).ok).toBe(false);
    await setUserDisabled(db, adminId, userId, false);
    expect((await login(db, { email: 'books@example.com', password: PW })).ok).toBe(true);
    await expect(inviteUser(db, adminId, { email: 'books@example.com' })).rejects.toThrow(
      /already has an account/,
    );
  });

  it('password reset: only for active accounts, single use, signs out other sessions', async () => {
    expect(await requestPasswordReset(db, 'nobody@example.com')).toBeUndefined();
    const before = await login(db, { email: 'books@example.com', password: PW });
    if (!before.ok) throw new Error('login failed');
    const r = await requestPasswordReset(db, 'Books@Example.com');
    expect(r?.email).toBe('books@example.com');
    const done = await completeTokenFlow(db, {
      token: r!.token,
      purpose: 'reset',
      password: 'new-tidy-socket-99',
    });
    expect(await getSessionUser(db, before.token)).toBeNull();
    expect(await getSessionUser(db, done.sessionToken)).not.toBeNull();
    expect(
      (await login(db, { email: 'books@example.com', password: 'new-tidy-socket-99' })).ok,
    ).toBe(true);
    await expect(
      completeTokenFlow(db, {
        token: r!.token,
        purpose: 'reset',
        password: 'another-tidy-socket-1',
      }),
    ).rejects.toThrow(/expired/);
  });

  it('change password keeps this session, ends the others', async () => {
    const a = await login(db, { email: 'owner@example.com', password: PW });
    const b = await login(db, { email: 'owner@example.com', password: PW });
    if (!a.ok || !b.ok) throw new Error('login failed');
    const me = (await getSessionUser(db, a.token))!;
    await expect(changePassword(db, me, 'wrong', 'whatever-long-enough')).rejects.toThrow(
      /current password/,
    );
    await changePassword(db, me, PW, 'fresh-new-wrench-77');
    expect(await getSessionUser(db, a.token)).not.toBeNull();
    expect(await getSessionUser(db, b.token)).toBeNull();
  });

  it('audits who did what', async () => {
    const rows = await db.select().from(auditEvent);
    const actions = rows.map((r) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'user.invited',
        'user.invite-accepted',
        'user.locked',
        'role.created',
        'user.disabled',
        'user.password-reset',
      ]),
    );
    expect(rows.find((r) => r.action === 'role.created')!.userId).toBe(adminId);
  });

  it('gives permissions added by a release to the built-in roles once', async () => {
    const manager = async () =>
      (await db.select().from(appRole).where(eq(appRole.name, 'Manager')))[0]!.permissions;
    // A database from before onboarding: no record of known permissions, Manager without them.
    await db.delete(appSetting).where(eq(appSetting.key, 'roles.known-permissions'));
    await db
      .update(appRole)
      .set({ permissions: ['dashboard.view', 'payouts.view'] })
      .where(eq(appRole.name, 'Manager'));
    await ensureDefaultRoles(db);
    expect(await manager()).toEqual(
      expect.arrayContaining(['onboarding.view', 'onboarding.settings']),
    );
    // Permissions that already existed stay as the admin left them.
    expect(await manager()).not.toContain('payouts.send');
    expect(await manager()).not.toContain('listings.publish');
    // An admin removes one; it is not added back.
    await db
      .update(appRole)
      .set({ permissions: ['dashboard.view'] })
      .where(eq(appRole.name, 'Manager'));
    await ensureDefaultRoles(db);
    expect(await manager()).toEqual(['dashboard.view']);
  });
});
