import type { Metadata } from 'next';
import { listBackups, RETENTION } from '@emp/backup';
import { Alert } from '@/components/form';
import { Page } from '@/components/page';
import { requireUser } from '@/lib/auth';
import { db } from '@/lib/server';
import { loadEnv } from '@emp/config';
import { BackupNow, BackupsTable } from './backups-client';

export const metadata: Metadata = { title: 'Backups' };
export const dynamic = 'force-dynamic';

export default async function BackupsPage() {
  await requireUser('backups.manage');
  const rows = await listBackups(db());
  const keyMissing = !loadEnv().TOKEN_ENCRYPTION_KEY;
  return (
    <Page
      title="Backups"
      description={`Encrypted database backups, every night at 1:30 AM ET. Kept: ${RETENTION.daily} daily, ${RETENTION.weekly} weekly and ${RETENTION.monthly} monthly; manual backups ${RETENTION.manualDays} days. The newest is test-restored on the 1st of each month.`}
      actions={<BackupNow />}
    >
      {keyMissing ? (
        <Alert kind="error">TOKEN_ENCRYPTION_KEY is not set, so backups cannot be made.</Alert>
      ) : null}
      <Alert kind="warning">
        Backups live on this server ({loadEnv().BACKUP_DIR}) and can only be opened with this
        server&apos;s TOKEN_ENCRYPTION_KEY. Keep a copy of <code>deploy/.env</code> somewhere safe,
        and download a backup now and then to keep off the server.
      </Alert>
      <BackupsTable
        rows={rows.map((r) => ({
          id: r.id,
          fileName: r.fileName,
          kind: r.kind,
          status: r.status,
          sizeBytes: r.sizeBytes,
          startedAt: r.startedAt.toISOString(),
          error: r.error,
          verifiedAt: r.verifiedAt?.toISOString() ?? null,
          verifyStatus: r.verifyStatus,
          verifyDetail: r.verifyDetail,
        }))}
      />
    </Page>
  );
}
