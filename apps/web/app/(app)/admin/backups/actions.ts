'use server';

import { revalidatePath } from 'next/cache';
import {
  BackupError,
  createBackup,
  deleteBackup,
  getBackup,
  restoreBackup,
  verifyBackup,
} from '@emp/backup';
import type { FormState } from '@/components/form';
import { errorMessage } from '@/lib/actions';
import { assertPermission } from '@/lib/auth';
import { backupConfig, db } from '@/lib/server';

const fail = (err: unknown): FormState => ({
  error: err instanceof BackupError ? err.message : errorMessage(err),
});

export async function backupNowAction(_: FormState): Promise<FormState> {
  try {
    const user = await assertPermission('backups.manage');
    const b = await createBackup(db(), backupConfig(), { kind: 'manual', userId: user.id });
    revalidatePath('/admin/backups');
    return { ok: `Backup ${b.fileName} created.` };
  } catch (err) {
    revalidatePath('/admin/backups');
    return fail(err);
  }
}

export async function backupRowAction(_: FormState, form: FormData): Promise<FormState> {
  try {
    const user = await assertPermission('backups.manage');
    const id = Number(form.get('id'));
    const op = String(form.get('op'));
    let result: FormState;
    if (op === 'verify') {
      const v = await verifyBackup(db(), backupConfig(), id, { userId: user.id });
      result =
        v.verifyStatus === 'ok'
          ? { ok: `Verified ${v.fileName}: it restores cleanly (${v.verifyDetail}).` }
          : { error: `Verification failed for ${v.fileName}: ${v.verifyDetail}` };
    } else if (op === 'delete') {
      const b = await getBackup(db(), id);
      await deleteBackup(db(), backupConfig(), id, { userId: user.id });
      result = { ok: `Deleted ${b.fileName}.` };
    } else if (op === 'restore') {
      const b = await getBackup(db(), id);
      if (String(form.get('confirm') ?? '').trim() !== 'RESTORE') {
        return { error: 'Type RESTORE to confirm.' };
      }
      const r = await restoreBackup(db(), backupConfig(), b.id, { userId: user.id });
      result = {
        ok: `Restored the backup from ${b.startedAt.toLocaleString('en-US', { timeZone: 'America/New_York' })} ET. The data as it was just before is saved as ${r.preRestore.fileName}; restore that to undo. If you are signed out, sign in again.`,
      };
    } else {
      return { error: 'Unknown action.' };
    }
    revalidatePath('/admin/backups');
    return result;
  } catch (err) {
    revalidatePath('/admin/backups');
    return fail(err);
  }
}
