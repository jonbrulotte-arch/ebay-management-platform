import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { audit } from '@emp/auth';
import { backupPath, getBackup } from '@emp/backup';
import { currentUser } from '@/lib/auth';
import { backupConfig, db } from '@/lib/server';

export const dynamic = 'force-dynamic';

/** Download an (encrypted) backup file, e.g. to keep a copy off the server. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await currentUser();
  if (!user) return Response.json({ error: 'Sign in first.' }, { status: 401 });
  if (!user.permissions.has('backups.manage')) {
    return Response.json({ error: 'Not allowed.' }, { status: 403 });
  }
  const id = Number((await params).id);
  const row = await getBackup(db(), id).catch(() => undefined);
  if (!row || row.status !== 'ok') return Response.json({ error: 'Not found.' }, { status: 404 });
  const path = backupPath(backupConfig(), row);
  const info = await stat(path).catch(() => undefined);
  if (!info) return Response.json({ error: 'The file is missing.' }, { status: 404 });
  await audit(db(), { userId: user.id, action: 'backup.downloaded', target: row.fileName });
  return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(info.size),
      'Content-Disposition': `attachment; filename="${row.fileName}"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
