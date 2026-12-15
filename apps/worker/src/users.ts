/**
 * User administration from the server's command line (first Admin, and recovery when nobody can
 * sign in). Prints one-time links; never prints passwords or stored tokens.
 *
 *   tsx src/users.ts create-admin --email you@company.com [--name "Your Name"]
 *   tsx src/users.ts reset-link --email you@company.com      24-hour password reset link
 *   tsx src/users.ts unlock --email you@company.com          clear a failed-sign-in lock
 *   tsx src/users.ts list
 */
import { parseArgs } from 'node:util';
import { eq } from 'drizzle-orm';
import {
  ADMIN_ROLE,
  adminResetLink,
  AuthError,
  ensureDefaultRoles,
  inviteUser,
  listUsers,
} from '@emp/auth';
import { appUser } from '@emp/db';
import { runMigrations } from '@emp/db/migrate';
import { createContext } from './context';

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: { email: { type: 'string' }, name: { type: 'string' } },
});
const command = positionals[0];

const ctx = createContext();
const link = (path: string, token: string) => {
  const url = new URL(path, ctx.env.APP_BASE_URL);
  url.searchParams.set('token', token);
  return url.toString();
};

try {
  await runMigrations(ctx.env.DATABASE_URL);
  await ensureDefaultRoles(ctx.db);
  const email = args.email?.trim().toLowerCase();
  const needEmail = () => {
    if (!email) throw new AuthError('Pass --email.');
    return email;
  };
  const userByEmail = async () => {
    const [u] = await ctx.db.select().from(appUser).where(eq(appUser.email, needEmail()));
    if (!u) throw new AuthError(`No user with email ${email}.`);
    return u;
  };

  switch (command) {
    case 'create-admin': {
      const inv = await inviteUser(ctx.db, null, {
        email: needEmail(),
        name: args.name,
        roleName: ADMIN_ROLE,
      });
      console.log(`Admin invitation for ${email} (expires ${inv.expiresAt.toISOString()}).`);
      console.log('Open this link to choose a password; it works once:\n');
      console.log(`  ${link('/invite', inv.token)}\n`);
      break;
    }
    case 'reset-link': {
      const u = await userByEmail();
      const r = await adminResetLink(ctx.db, u.id, u.id);
      console.log(`Password reset link for ${r.email} (expires ${r.expiresAt.toISOString()}):\n`);
      console.log(`  ${link('/reset-password', r.token)}\n`);
      break;
    }
    case 'unlock': {
      const u = await userByEmail();
      await ctx.db
        .update(appUser)
        .set({ lockedUntil: null, failedLogins: 0 })
        .where(eq(appUser.id, u.id));
      console.log(`${u.email} unlocked.`);
      break;
    }
    case 'list': {
      for (const u of await listUsers(ctx.db)) {
        console.log(
          [
            u.email,
            u.name || '-',
            u.roleName,
            u.status,
            u.lastLoginAt?.toISOString() ?? 'never',
          ].join('\t'),
        );
      }
      break;
    }
    default:
      console.log('Usage: users <create-admin|reset-link|unlock|list> [--email x] [--name y]');
      process.exitCode = 2;
  }
} catch (err) {
  console.error(err instanceof AuthError ? err.message : err);
  process.exitCode = 1;
} finally {
  await ctx.close();
}
