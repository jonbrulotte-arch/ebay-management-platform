import { describe, expect, it } from 'vitest';
import { hashPassword, hashToken, newToken, passwordProblem, verifyPassword } from './crypto';
import { ALL_PERMISSIONS, DEFAULT_ROLES, effectivePermissions } from './permissions';

describe('passwords', () => {
  it('hashes with scrypt and verifies', async () => {
    const h = await hashPassword('correct horse battery');
    expect(h.startsWith('scrypt$32768$8$1$')).toBe(true);
    expect(await verifyPassword('correct horse battery', h)).toBe(true);
    expect(await verifyPassword('wrong horse battery', h)).toBe(false);
    expect(await verifyPassword('x', null)).toBe(false);
    expect(await hashPassword('same')).not.toBe(await hashPassword('same')); // salted
  });

  it('rejects weak passwords', () => {
    expect(passwordProblem('short')).toMatch(/12/);
    expect(passwordProblem('aaaaaaaaaaaaaa')).toMatch(/repeated/);
    expect(passwordProblem('myPassword-2026!')).toMatch(/common/);
    expect(passwordProblem('jonathan-likes-tools', 'jonathan@example.com')).toMatch(/email/);
    expect(passwordProblem('tidy-socket-wrench-42')).toBeNull();
  });

  it('stores only token hashes', () => {
    const { token, hash } = newToken();
    expect(token).not.toBe(hash);
    expect(hashToken(token)).toBe(hash);
  });
});

describe('roles', () => {
  it('Admin always has every permission, others only valid stored ones', () => {
    expect(effectivePermissions({ name: 'Admin', system: true, permissions: [] }).size).toBe(
      ALL_PERMISSIONS.length,
    );
    expect([
      ...effectivePermissions({
        name: 'Admin',
        system: false,
        permissions: ['payouts.view', 'nope'],
      }),
    ]).toEqual(['payouts.view']);
    const viewer = DEFAULT_ROLES.find((r) => r.name === 'Viewer')!;
    expect(viewer.permissions).not.toContain('payouts.send');
  });
});
