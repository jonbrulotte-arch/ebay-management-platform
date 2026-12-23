/**
 * Backups from the server's command line (the Backups page does the same for Admins).
 *
 *   tsx src/backup.ts list
 *   tsx src/backup.ts create                     take a manual backup now
 *   tsx src/backup.ts verify --id 12             restore into a scratch database and check it
 *   tsx src/backup.ts restore --id 12 --yes      replace the database (takes a pre-restore backup first)
 *   tsx src/backup.ts import --file /backups/x.dump.enc   catalogue a copied-in backup file
 *   tsx src/backup.ts decrypt --id 12 --out /backups/x.dump   plain pg_dump file, for pg_restore by hand
 */
import { createWriteStream } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  backupKey,
  backupPath,
  createBackup,
  decryptFile,
  getBackup,
  importBackupFile,
  listBackups,
  restoreBackup,
  verifyBackup,
} from '@emp/backup';
import { createContext } from './context';

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    id: { type: 'string' },
    file: { type: 'string' },
    out: { type: 'string' },
    yes: { type: 'boolean' },
  },
});

const ctx = createContext();
const cfg = ctx.backupConfig();
const id = () => {
  const n = Number(args.id);
  if (!Number.isInteger(n)) throw new Error('Pass --id (see `list`).');
  return n;
};
const mb = (n: number | null) => (n == null ? '-' : `${(n / 1048576).toFixed(1)} MB`);

try {
  switch (positionals[0]) {
    case 'list':
      for (const b of await listBackups(ctx.db)) {
        console.log(
          [
            b.id,
            b.startedAt.toISOString(),
            b.kind,
            b.status,
            mb(b.sizeBytes),
            b.verifyStatus ? `verified ${b.verifyStatus}` : '',
            b.fileName,
          ].join('\t'),
        );
      }
      break;
    case 'create': {
      const b = await createBackup(ctx.db, cfg, { kind: 'manual' });
      console.log(`Backup ${b.id}: ${backupPath(cfg, b)} (${mb(b.sizeBytes)})`);
      break;
    }
    case 'verify': {
      const v = await verifyBackup(ctx.db, cfg, id());
      console.log(`${v.verifyStatus}: ${v.verifyDetail}`);
      if (v.verifyStatus !== 'ok') process.exitCode = 1;
      break;
    }
    case 'restore': {
      const b = await getBackup(ctx.db, id());
      if (!args.yes) {
        console.log(
          `This replaces ALL data with backup ${b.id} from ${b.startedAt.toISOString()}.\nA pre-restore backup is taken first. Re-run with --yes to go ahead.`,
        );
        process.exitCode = 2;
        break;
      }
      const r = await restoreBackup(ctx.db, cfg, b.id, { userId: null });
      console.log(
        `Restored ${r.restored.fileName}. To undo, restore pre-restore backup ${r.preRestore.id}.`,
      );
      break;
    }
    case 'import': {
      if (!args.file) throw new Error('Pass --file.');
      const b = await importBackupFile(ctx.db, cfg, args.file);
      console.log(`Imported as backup ${b.id}. Verify it, then restore it with --id ${b.id}.`);
      break;
    }
    case 'decrypt': {
      if (!args.out) throw new Error('Pass --out.');
      const b = await getBackup(ctx.db, id());
      await decryptFile(
        backupPath(cfg, b),
        backupKey(cfg.encryptionKey),
        createWriteStream(args.out, { mode: 0o600, flags: 'wx' }),
      );
      console.log(`Wrote ${args.out} (pg_dump custom format).`);
      break;
    }
    default:
      console.log(
        'Usage: backup <list|create|verify|restore|import|decrypt> [--id n] [--file f] [--out f] [--yes]',
      );
      process.exitCode = 2;
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await ctx.close();
}
