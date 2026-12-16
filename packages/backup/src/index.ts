/**
 * Database backup and restore.
 *
 * A backup is `pg_dump --format=custom` of the app's schemas (not the pg-boss job queue), encrypted
 * with AES-256-GCM (see crypto.ts) into BACKUP_DIR, and catalogued in the `backup` table.
 * Restore first takes a "pre-restore" backup, checks the file, then replaces the public and drizzle
 * schemas in one transaction and re-applies any newer migrations. The backup catalogue itself is
 * kept as it is (it describes the files on disk, not the data being restored).
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { join } from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import { and, desc, eq, isNull, lt, sql } from 'drizzle-orm';
import { auditEvent, backup, createDb, type Db } from '@emp/db';
import { runMigrations } from '@emp/db/migrate';
import { backupKey, decryptFile, encryptToFile, sha256File, verifyFile } from './crypto';

export * from './crypto';

export interface BackupConfig {
  /** The database to back up / restore into. */
  databaseUrl: string;
  /** Folder for the encrypted files. */
  dir: string;
  /** TOKEN_ENCRYPTION_KEY (base64, 32 bytes). */
  encryptionKey: string;
  /** Folder holding pg_dump / pg_restore / psql, if they are not on PATH. */
  pgBin?: string;
  /** Time zone used to group scheduled backups into days, weeks and months. */
  timeZone?: string;
}

export type BackupKind = 'scheduled' | 'manual' | 'pre-restore';
export type BackupRow = typeof backup.$inferSelect;

export class BackupError extends Error {}

/** Keep this many of each (grandfather-father-son) for scheduled backups. */
export const RETENTION = { daily: 14, weekly: 8, monthly: 12, manualDays: 90, preRestoreDays: 30 };
const DAY = 86_400_000;
/** A backup still marked running after this long is assumed to have crashed. */
const STALE_RUNNING_MS = 6 * 3600_000;

// -------------------------------------------------------------------------------------------------
// Postgres client tools

/** libpq environment for a connection URL, so the password never appears on a command line. */
export function pgEnv(url: string): Record<string, string> {
  const u = new URL(url);
  const env: Record<string, string> = {
    PGHOST: u.hostname,
    PGPORT: u.port || '5432',
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.slice(1)),
    PGCONNECT_TIMEOUT: '15',
  };
  const sslmode = u.searchParams.get('sslmode');
  if (sslmode) env.PGSSLMODE = sslmode;
  return env;
}

function run(cfg: BackupConfig, cmd: string, args: string[], url: string) {
  const child = spawn(cfg.pgBin ? join(cfg.pgBin, cmd) : cmd, args, {
    env: { ...process.env, LANG: 'C.UTF-8', ...pgEnv(url) } as NodeJS.ProcessEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d: Buffer) => {
    if (stderr.length < 8000) stderr += d.toString();
  });
  const done = new Promise<void>((resolve, reject) => {
    child.on('error', (err) =>
      reject(
        new BackupError(
          (err as NodeJS.ErrnoException).code === 'ENOENT'
            ? `${cmd} is not installed (PostgreSQL 16 client tools are needed for backups)`
            : `${cmd}: ${err.message}`,
        ),
      ),
    );
    child.on('close', (code) =>
      code === 0
        ? resolve()
        : reject(new BackupError(`${cmd} failed (exit ${code}): ${stderr.trim().slice(-1500)}`)),
    );
  });
  return { child, done };
}

/** Dump the app's schemas (custom format) as a stream. */
function dump(cfg: BackupConfig) {
  return run(
    cfg,
    'pg_dump',
    ['--format=custom', '--exclude-schema=pgboss', '--no-owner', '--no-privileges'],
    cfg.databaseUrl,
  );
}

/** Replace the public and drizzle schemas of `url` with the contents of an encrypted backup. */
async function restoreInto(cfg: BackupConfig, file: string, url: string): Promise<void> {
  const key = backupKey(cfg.encryptionKey);
  const restore = run(cfg, 'pg_restore', ['--no-owner', '--no-privileges', '--file=-'], url);
  const psql = run(
    cfg,
    'psql',
    ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '--file=-'],
    url,
  );
  const script = new PassThrough();
  script.pipe(psql.child.stdin);
  script.write(
    'DROP SCHEMA IF EXISTS drizzle CASCADE;\nDROP SCHEMA IF EXISTS public CASCADE;\nCREATE SCHEMA public;\n',
  );
  restore.child.stdout.pipe(script);
  restore.child.stdin.on('error', () => {}); // reported via pg_restore's exit code instead
  psql.child.stdin.on('error', () => {});
  await Promise.all([decryptFile(file, key, restore.child.stdin), restore.done, psql.done]);
}

async function schemaVersion(db: Db): Promise<number> {
  const rows = await db.execute<{ n: number }>(
    sql`select case when to_regclass('drizzle.__drizzle_migrations') is null then 0
        else (select count(*)::int from drizzle.__drizzle_migrations) end as n`,
  );
  return Number(rows[0]?.n ?? 0);
}

// -------------------------------------------------------------------------------------------------
// Catalogue

export async function listBackups(db: Db): Promise<BackupRow[]> {
  return db.select().from(backup).where(isNull(backup.deletedAt)).orderBy(desc(backup.startedAt));
}

export async function getBackup(db: Db, id: number): Promise<BackupRow> {
  const [row] = await db
    .select()
    .from(backup)
    .where(and(eq(backup.id, id), isNull(backup.deletedAt)));
  if (!row) throw new BackupError('Backup not found.');
  return row;
}

export function backupPath(cfg: BackupConfig, row: Pick<BackupRow, 'fileName'>): string {
  if (!/^[\w.-]+$/.test(row.fileName)) throw new BackupError('Bad backup file name.');
  return join(cfg.dir, row.fileName);
}

async function assertIdle(db: Db) {
  const [busy] = await db
    .select({ id: backup.id })
    .from(backup)
    .where(
      and(
        eq(backup.status, 'running'),
        sql`${backup.startedAt} > now() - ${`${STALE_RUNNING_MS / 1000} seconds`}::interval`,
      ),
    );
  if (busy)
    throw new BackupError('Another backup or restore is running. Try again in a few minutes.');
}

async function audit(
  db: Db,
  userId: number | null | undefined,
  action: string,
  target: string,
  details?: unknown,
) {
  await db.insert(auditEvent).values({
    actor: userId ? 'user' : 'worker',
    userId: userId ?? null,
    action,
    target,
    details: details ?? null,
  });
}

function stamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
}

// -------------------------------------------------------------------------------------------------
// Operations

export async function createBackup(
  db: Db,
  cfg: BackupConfig,
  opts: { kind: BackupKind; userId?: number | null },
): Promise<BackupRow> {
  await assertIdle(db);
  await mkdir(cfg.dir, { recursive: true, mode: 0o700 });
  const startedAt = new Date();
  const fileName = `emp-${stamp(startedAt)}-${opts.kind}-${randomBytes(3).toString('hex')}.dump.enc`;
  const [row] = await db
    .insert(backup)
    .values({
      fileName,
      kind: opts.kind,
      status: 'running',
      startedAt,
      createdByUserId: opts.userId ?? null,
      schemaVersion: await schemaVersion(db),
    })
    .returning();
  const final = backupPath(cfg, row!);
  const part = `${final}.part`;
  try {
    const { child, done } = dump(cfg);
    const [written] = await Promise.all([
      encryptToFile(child.stdout as Readable, part, backupKey(cfg.encryptionKey)),
      done,
    ]);
    await rename(part, final);
    const [ok] = await db
      .update(backup)
      .set({ status: 'ok', ...written, finishedAt: new Date() })
      .where(eq(backup.id, row!.id))
      .returning();
    await audit(db, opts.userId, 'backup.created', fileName, {
      kind: opts.kind,
      sizeBytes: written.sizeBytes,
    });
    return ok!;
  } catch (err) {
    await rm(part, { force: true });
    const message = err instanceof Error ? err.message : String(err);
    await db
      .update(backup)
      .set({ status: 'failed', error: message.slice(0, 2000), finishedAt: new Date() })
      .where(eq(backup.id, row!.id));
    await audit(db, opts.userId, 'backup.failed', fileName, { error: message.slice(0, 500) });
    throw err instanceof BackupError ? err : new BackupError(message);
  }
}

/** Check a backup can be read and that its SHA-256 matches the catalogue. */
async function checkFile(cfg: BackupConfig, row: BackupRow): Promise<string> {
  if (row.status !== 'ok') throw new BackupError('Only completed backups can be used.');
  const file = backupPath(cfg, row);
  await stat(file).catch(() => {
    throw new BackupError(`The file ${row.fileName} is missing from ${cfg.dir}.`);
  });
  if (row.sha256 && (await sha256File(file)) !== row.sha256) {
    throw new BackupError('The backup file has changed since it was made (checksum mismatch).');
  }
  await verifyFile(file, backupKey(cfg.encryptionKey));
  return file;
}

/**
 * Prove a backup restores: decrypt it into a temporary database, count what came back, drop it.
 * Needs permission to create databases (the Postgres container's user has it).
 */
export async function verifyBackup(
  db: Db,
  cfg: BackupConfig,
  id: number,
  opts: { userId?: number | null } = {},
): Promise<BackupRow> {
  const row = await getBackup(db, id);
  const url = new URL(cfg.databaseUrl);
  const scratch = `${decodeURIComponent(url.pathname.slice(1))}_verify_${Date.now().toString(36)}`;
  const scratchUrl = new URL(cfg.databaseUrl);
  scratchUrl.pathname = `/${scratch}`;
  let status: 'ok' | 'failed' = 'failed';
  let detail: string;
  try {
    const file = await checkFile(cfg, row);
    await db.execute(sql.raw(`create database "${scratch}"`));
    try {
      await restoreInto(cfg, file, scratchUrl.toString());
      const c = createDb(scratchUrl.toString(), { max: 1 });
      try {
        const [counts] = await c.db.execute<Record<string, number>>(sql`select
          (select count(*)::int from information_schema.tables where table_schema = 'public') as tables,
          (select count(*)::int from app_user) as users,
          (select count(*)::int from salsify_product) as salsify_products,
          (select count(*)::int from ebay_listing) as ebay_listings,
          (select count(*)::int from payout_report_file) as payout_files`);
        detail = Object.entries(counts ?? {})
          .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`)
          .join(', ');
        status = 'ok';
      } finally {
        await c.sql.end();
      }
    } finally {
      await db.execute(sql.raw(`drop database if exists "${scratch}" with (force)`));
    }
  } catch (err) {
    detail = err instanceof Error ? err.message : String(err);
  }
  const [updated] = await db
    .update(backup)
    .set({ verifiedAt: new Date(), verifyStatus: status, verifyDetail: detail.slice(0, 2000) })
    .where(eq(backup.id, id))
    .returning();
  await audit(db, opts.userId, `backup.verify-${status}`, row.fileName, {
    detail: detail.slice(0, 500),
  });
  return updated!;
}

/**
 * Replace the database with a backup. Takes a pre-restore backup first, so a restore can be undone
 * by restoring that one.
 */
export async function restoreBackup(
  db: Db,
  cfg: BackupConfig,
  id: number,
  opts: { userId?: number | null },
): Promise<{ restored: BackupRow; preRestore: BackupRow }> {
  const row = await getBackup(db, id);
  const current = await schemaVersion(db);
  if ((row.schemaVersion ?? 0) > current) {
    throw new BackupError(
      'This backup was made by a newer version of the platform. Update the platform first, then restore.',
    );
  }
  const file = await checkFile(cfg, row);
  const preRestore = await createBackup(db, cfg, { kind: 'pre-restore', userId: opts.userId });

  // The catalogue describes the files on disk, so it survives the restore unchanged.
  const catalogue = await db.select().from(backup);
  await restoreInto(cfg, file, cfg.databaseUrl);
  await runMigrations(cfg.databaseUrl);
  await db.transaction(async (tx) => {
    await tx.delete(backup);
    if (catalogue.length) await tx.insert(backup).values(catalogue);
    await tx.execute(
      sql`select setval(pg_get_serial_sequence('backup', 'id'), greatest((select max(id) from backup), 1))`,
    );
  });
  await audit(db, opts.userId, 'backup.restored', row.fileName, {
    preRestore: preRestore.fileName,
    backupTakenAt: row.startedAt,
  });
  return { restored: row, preRestore };
}

export async function deleteBackup(
  db: Db,
  cfg: BackupConfig,
  id: number,
  opts: { userId?: number | null; reason?: string } = {},
): Promise<void> {
  const row = await getBackup(db, id);
  if (row.status === 'running') throw new BackupError('That backup is still running.');
  await rm(backupPath(cfg, row), { force: true });
  await rm(`${backupPath(cfg, row)}.part`, { force: true });
  await db.update(backup).set({ deletedAt: new Date() }).where(eq(backup.id, id));
  await audit(
    db,
    opts.userId,
    'backup.deleted',
    row.fileName,
    opts.reason ? { reason: opts.reason } : undefined,
  );
}

/** Which backups the retention policy keeps (pure, for testing). */
export function backupsToKeep(
  rows: BackupRow[],
  now: Date,
  timeZone = 'America/New_York',
): Set<number> {
  const keep = new Set<number>();
  const ok = rows
    .filter((r) => r.status === 'ok' && !r.deletedAt)
    .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
  if (ok[0]) keep.add(ok[0].id); // never delete the newest good backup

  const parts = (d: Date) => {
    const [y, m, day] = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .format(d)
      .split('-');
    const local = Date.UTC(Number(y), Number(m) - 1, Number(day));
    const monday = new Date(local - ((new Date(local).getUTCDay() + 6) % 7) * DAY);
    return { day: `${y}-${m}-${day}`, week: monday.toISOString().slice(0, 10), month: `${y}-${m}` };
  };
  const days = new Set<string>();
  const weeks = new Set<string>();
  const months = new Set<string>();
  for (const r of ok) {
    const age = now.getTime() - r.startedAt.getTime();
    if (r.kind === 'manual') {
      if (age < RETENTION.manualDays * DAY) keep.add(r.id);
      continue;
    }
    if (r.kind === 'pre-restore') {
      if (age < RETENTION.preRestoreDays * DAY) keep.add(r.id);
      continue;
    }
    const p = parts(r.startedAt);
    if (!days.has(p.day) && days.size < RETENTION.daily) {
      days.add(p.day);
      keep.add(r.id);
    }
    if (!weeks.has(p.week) && weeks.size < RETENTION.weekly) {
      weeks.add(p.week);
      keep.add(r.id);
    }
    if (!months.has(p.month) && months.size < RETENTION.monthly) {
      months.add(p.month);
      keep.add(r.id);
    }
  }
  return keep;
}

/** Apply the retention policy; also clears up failed and crashed attempts. */
export async function pruneBackups(db: Db, cfg: BackupConfig, now = new Date()): Promise<string[]> {
  await db
    .update(backup)
    .set({ status: 'failed', error: 'Interrupted', finishedAt: now })
    .where(
      and(
        eq(backup.status, 'running'),
        lt(backup.startedAt, new Date(now.getTime() - STALE_RUNNING_MS)),
      ),
    );
  const rows = await listBackups(db);
  const keep = backupsToKeep(rows, now, cfg.timeZone);
  const deleted: string[] = [];
  for (const r of rows) {
    if (r.status === 'running' || keep.has(r.id)) continue;
    if (r.status === 'failed' && now.getTime() - r.startedAt.getTime() < 7 * DAY) continue;
    await deleteBackup(db, cfg, r.id, { reason: 'retention' });
    deleted.push(r.fileName);
  }
  return deleted;
}

/** The most recent completed backup, for the monthly verification. */
export async function latestBackup(db: Db): Promise<BackupRow | undefined> {
  const [row] = await db
    .select()
    .from(backup)
    .where(and(eq(backup.status, 'ok'), isNull(backup.deletedAt)))
    .orderBy(desc(backup.startedAt))
    .limit(1);
  return row;
}

/**
 * Add a backup file from elsewhere (another server, an offsite copy) to the catalogue so it can be
 * verified and restored. It must have been made with the same TOKEN_ENCRYPTION_KEY.
 */
export async function importBackupFile(
  db: Db,
  cfg: BackupConfig,
  path: string,
  opts: { userId?: number | null } = {},
): Promise<BackupRow> {
  await verifyFile(path, backupKey(cfg.encryptionKey));
  await mkdir(cfg.dir, { recursive: true, mode: 0o700 });
  const now = new Date();
  const original = basename(path).replace(/[^\w.-]/g, '_');
  const fileName = `emp-${stamp(now)}-imported-${randomBytes(3).toString('hex')}.dump.enc`;
  await copyFile(path, join(cfg.dir, fileName));
  const { size } = await stat(join(cfg.dir, fileName));
  const [row] = await db
    .insert(backup)
    .values({
      fileName,
      kind: 'manual',
      status: 'ok',
      startedAt: now,
      finishedAt: now,
      sizeBytes: size,
      sha256: await sha256File(join(cfg.dir, fileName)),
      createdByUserId: opts.userId ?? null,
      error: `Imported from ${original}`,
    })
    .returning();
  await audit(db, opts.userId, 'backup.imported', fileName, { from: original });
  return row!;
}
