import { createBackup, latestBackup, pruneBackups, verifyBackup } from '@emp/backup';
import type { Context } from '../context';
import { log } from '../log';

/** Nightly: encrypted backup, then apply the retention policy. */
export async function nightlyBackupJob(ctx: Context) {
  const cfg = ctx.backupConfig();
  const b = await createBackup(ctx.db, cfg, { kind: 'scheduled' });
  const pruned = await pruneBackups(ctx.db, cfg);
  log('info', 'backup', { file: b.fileName, sizeBytes: b.sizeBytes, pruned: pruned.length });
  return `${b.fileName}, ${pruned.length} old backups pruned`;
}

/** Monthly: prove the newest backup restores, by restoring it into a scratch database. */
export async function verifyBackupJob(ctx: Context) {
  const latest = await latestBackup(ctx.db);
  if (!latest) {
    log('warn', 'backup verify skipped: no backups yet');
    return;
  }
  const v = await verifyBackup(ctx.db, ctx.backupConfig(), latest.id);
  log(v.verifyStatus === 'ok' ? 'info' : 'error', 'backup verify', {
    file: v.fileName,
    status: v.verifyStatus,
    detail: v.verifyDetail,
  });
  if (v.verifyStatus !== 'ok') throw new Error(`backup verification failed: ${v.verifyDetail}`);
}
