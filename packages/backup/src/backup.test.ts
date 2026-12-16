import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { BackupRow } from './index';
import { backupKey, backupsToKeep, decryptFile, encryptToFile, verifyFile } from './index';

const KEY = backupKey(Buffer.alloc(32, 7).toString('base64'));

describe('backup file encryption', () => {
  it('round-trips and detects tampering or the wrong key', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'emp-bak-'));
    try {
      const file = join(dir, 'x.enc');
      const data = Buffer.from('PGDMP'.repeat(50_000));
      const w = await encryptToFile(
        Readable.from([data.subarray(0, 1000), data.subarray(1000)]),
        file,
        KEY,
      );
      expect(w.sizeBytes).toBe(data.length + 8 + 12 + 16);
      await verifyFile(file, KEY);
      const out = new PassThrough();
      const chunks: Buffer[] = [];
      out.on('data', (c: Buffer) => chunks.push(c));
      await decryptFile(file, KEY, out);
      expect(Buffer.concat(chunks).equals(data)).toBe(true);

      await expect(
        verifyFile(file, backupKey(Buffer.alloc(32, 8).toString('base64'))),
      ).rejects.toThrow(/different TOKEN_ENCRYPTION_KEY/);
      const bytes = await readFile(file);
      bytes[5000]! ^= 1;
      await writeFile(file, bytes);
      await expect(verifyFile(file, KEY)).rejects.toThrow(/damaged/);
      await expect(encryptToFile(Readable.from(['x']), file, KEY)).rejects.toThrow(/EEXIST/); // never overwrites
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('retention', () => {
  const row = (id: number, iso: string, kind = 'scheduled', status = 'ok') =>
    ({ id, kind, status, startedAt: new Date(iso), deletedAt: null }) as unknown as BackupRow;

  it('keeps 14 daily, 8 weekly and 12 monthly scheduled backups, plus recent manual ones', () => {
    const now = new Date('2026-12-15T12:00:00Z');
    const rows: BackupRow[] = [];
    // One nightly backup (06:30 UTC = 1:30 ET) for 400 days.
    for (let i = 0; i < 400; i++)
      rows.push(row(i + 1, new Date(Date.UTC(2026, 11, 15, 6, 30) - i * 86_400_000).toISOString()));
    rows.push(
      row(1001, '2026-10-01T12:00:00Z', 'manual'),
      row(1002, '2026-08-01T12:00:00Z', 'manual'),
    );
    rows.push(
      row(1003, '2026-12-01T12:00:00Z', 'pre-restore'),
      row(1004, '2026-10-01T12:00:00Z', 'pre-restore'),
    );
    const keep = backupsToKeep(rows, now);
    const kept = rows.filter((r) => keep.has(r.id));
    const scheduled = kept.filter((r) => r.kind === 'scheduled');
    // 14 days, then weekly (Mondays' newest = Sunday nights) and monthly (last of each month) extras.
    expect(
      scheduled.filter((r) => now.getTime() - r.startedAt.getTime() < 14 * 86_400_000),
    ).toHaveLength(14);
    expect(scheduled.length).toBeGreaterThanOrEqual(14 + 5);
    expect(scheduled.length).toBeLessThanOrEqual(14 + 8 + 12);
    expect(Math.min(...scheduled.map((r) => r.startedAt.getTime()))).toBeGreaterThan(
      new Date('2025-12-01').getTime(),
    );
    expect(kept.map((r) => r.id)).toEqual(expect.arrayContaining([1001, 1003]));
    expect(keep.has(1002)).toBe(false);
    expect(keep.has(1004)).toBe(false);
  });

  it('always keeps the newest good backup', () => {
    const keep = backupsToKeep([row(1, '2024-01-01T00:00:00Z', 'manual')], new Date('2026-12-15'));
    expect(keep.has(1)).toBe(true);
  });
});
