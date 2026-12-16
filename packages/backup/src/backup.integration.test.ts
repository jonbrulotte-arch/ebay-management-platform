/** Real pg_dump / pg_restore against Postgres (needs TEST_DATABASE_URL and the PG 16 client tools). */
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appSetting, auditEvent, createDb, type Db } from '@emp/db';
import { freshTestDatabase } from '@emp/db/testing';
import {
  type BackupConfig,
  createBackup,
  listBackups,
  pruneBackups,
  restoreBackup,
  verifyBackup,
} from './index';

const base = process.env.TEST_DATABASE_URL;
const hasTools = (() => {
  try {
    execFileSync('pg_dump', ['--version']);
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!base || !hasTools)('backup and restore (integration)', () => {
  let db: Db;
  let close: () => Promise<void>;
  let cfg: BackupConfig;

  beforeAll(async () => {
    const url = await freshTestDatabase(base!, 'backup');
    const c = createDb(url, { max: 2 });
    db = c.db;
    close = () => c.sql.end();
    cfg = {
      databaseUrl: url,
      dir: await mkdtemp(join(tmpdir(), 'emp-backups-')),
      encryptionKey: Buffer.alloc(32, 3).toString('base64'),
    };
  });
  afterAll(async () => {
    await close?.();
    await rm(cfg.dir, { recursive: true, force: true });
  });

  const setting = async () =>
    (await db.select().from(appSetting).where(eq(appSetting.key, 'probe')))[0]?.value;

  it('backs up, restores (after a pre-restore backup) and keeps the backup catalogue', async () => {
    await db.insert(appSetting).values({ key: 'probe', value: { v: 'before' } });
    const b = await createBackup(db, cfg, { kind: 'manual' });
    expect(b).toMatchObject({ status: 'ok', kind: 'manual' });
    expect(b.sizeBytes).toBeGreaterThan(100);
    expect(b.schemaVersion).toBeGreaterThan(0);
    expect((await readFile(join(cfg.dir, b.fileName))).subarray(0, 8).toString()).toBe('EMPBAK1\n');

    await db
      .update(appSetting)
      .set({ value: { v: 'after' } })
      .where(eq(appSetting.key, 'probe'));
    await db.execute(sql`create table public.leftover (x int)`); // made after the backup

    const r = await restoreBackup(db, cfg, b.id, { userId: null });
    expect(await setting()).toEqual({ v: 'before' });
    const leftover = await db.execute(sql`select to_regclass('public.leftover') as t`);
    expect(leftover[0]!.t).toBeNull();
    // Both backups are still listed even though the restored data predates the pre-restore one.
    expect((await listBackups(db)).map((x) => x.kind).sort()).toEqual(['manual', 'pre-restore']);
    const actions = (await db.select().from(auditEvent)).map((e) => e.action);
    expect(actions).toContain('backup.restored');

    // Undo: restore the pre-restore backup.
    await restoreBackup(db, cfg, r.preRestore.id, { userId: null });
    expect(await setting()).toEqual({ v: 'after' });
  });

  it('verifies a backup by restoring it into a scratch database', async () => {
    const [b] = await listBackups(db);
    const v = await verifyBackup(db, cfg, b!.id);
    expect(v.verifyStatus).toBe('ok');
    expect(v.verifyDetail).toMatch(/tables: \d+/);
    const left = await db.execute(
      sql`select count(*)::int as n from pg_database where datname like '%_verify_%'`,
    );
    expect(left[0]!.n).toBe(0);
  });

  it('refuses tampered files and leaves the database alone', async () => {
    const b = await createBackup(db, cfg, { kind: 'manual' });
    const file = join(cfg.dir, b.fileName);
    const bytes = await readFile(file);
    bytes[bytes.length - 40]! ^= 1;
    await writeFile(file, bytes);
    await expect(restoreBackup(db, cfg, b.id, { userId: null })).rejects.toThrow(/checksum/);
    expect((await verifyBackup(db, cfg, b.id)).verifyStatus).toBe('failed');
    expect(await setting()).toEqual({ v: 'after' });
  });

  it('prune keeps everything recent', async () => {
    expect(await pruneBackups(db, cfg)).toEqual([]);
  });
});
