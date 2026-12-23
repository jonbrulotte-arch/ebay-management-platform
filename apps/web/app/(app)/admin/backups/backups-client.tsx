'use client';

import { CheckCircle2, Download, History, Trash2 } from 'lucide-react';
import { useActionState, useState } from 'react';
import { FormMessage, SubmitButton } from '@/components/form';
import { EmptyRow, Table, Td, Th, Tr } from '@/components/page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { backupNowAction, backupRowAction } from './actions';

type Row = {
  id: number;
  fileName: string;
  kind: string;
  status: string;
  sizeBytes: number | null;
  startedAt: string;
  error: string | null;
  verifiedAt: string | null;
  verifyStatus: string | null;
  verifyDetail: string | null;
};

const fmt = (iso: string) =>
  new Date(iso).toLocaleString('en-US', {
    timeZone: 'America/New_York',
    dateStyle: 'medium',
    timeStyle: 'short',
  });
const size = (n: number | null) =>
  n == null
    ? '—'
    : n < 1048576
      ? `${Math.max(1, Math.round(n / 1024))} KB`
      : `${(n / 1048576).toFixed(1)} MB`;

export function BackupNow() {
  const [state, action] = useActionState(backupNowAction, undefined);
  return (
    <div className="flex flex-col items-end gap-2">
      <form action={action}>
        <SubmitButton pending="Backing up…">Back up now</SubmitButton>
      </form>
      {state ? (
        <div className="max-w-md">
          <FormMessage state={state} />
        </div>
      ) : null}
    </div>
  );
}

export function BackupsTable({ rows }: { rows: Row[] }) {
  const [state, action] = useActionState(backupRowAction, undefined);
  const [restoring, setRestoring] = useState<Row | null>(null);
  const iconBtn = 'rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700';
  return (
    <div className="space-y-3">
      <FormMessage state={state} />
      <Table>
        <thead>
          <tr>
            <Th>Taken (ET)</Th>
            <Th>Type</Th>
            <Th>Status</Th>
            <Th className="text-right">Size</Th>
            <Th>Test restore</Th>
            <Th className="text-right">Actions</Th>
          </tr>
        </thead>
        <tbody>
          {rows.length ? (
            rows.map((r) => (
              <Tr key={r.id}>
                <Td className="whitespace-nowrap">
                  {fmt(r.startedAt)}
                  <div className="font-mono text-xs text-gray-400">{r.fileName}</div>
                </Td>
                <Td>
                  <Badge
                    variant={
                      r.kind === 'scheduled'
                        ? 'secondary'
                        : r.kind === 'manual'
                          ? 'default'
                          : 'purple'
                    }
                  >
                    {r.kind}
                  </Badge>
                </Td>
                <Td>
                  {r.status === 'ok' ? (
                    <Badge variant="success">OK</Badge>
                  ) : r.status === 'running' ? (
                    <Badge variant="warning">Running</Badge>
                  ) : (
                    <span title={r.error ?? undefined}>
                      <Badge variant="destructive">Failed</Badge>
                    </span>
                  )}
                  {r.status === 'ok' && r.error ? (
                    <div className="text-xs text-gray-400">{r.error}</div>
                  ) : null}
                </Td>
                <Td className="text-right tabular-nums">{size(r.sizeBytes)}</Td>
                <Td>
                  {r.verifyStatus ? (
                    <span title={r.verifyDetail ?? undefined}>
                      <Badge variant={r.verifyStatus === 'ok' ? 'success' : 'destructive'}>
                        {r.verifyStatus === 'ok' ? 'Passed' : 'Failed'}
                      </Badge>{' '}
                      <span className="text-xs text-gray-500">{fmt(r.verifiedAt!)}</span>
                    </span>
                  ) : (
                    <span className="text-xs text-gray-400">Not tested</span>
                  )}
                </Td>
                <Td>
                  <div className="flex items-center justify-end gap-1">
                    {r.status === 'ok' ? (
                      <>
                        <a
                          href={`/api/backups/${r.id}`}
                          className={iconBtn}
                          title="Download (encrypted)"
                        >
                          <Download className="h-4 w-4" />
                        </a>
                        <form action={action}>
                          <input type="hidden" name="id" value={r.id} />
                          <input type="hidden" name="op" value="verify" />
                          <button
                            type="submit"
                            className={iconBtn}
                            title="Test restore into a scratch database"
                          >
                            <CheckCircle2 className="h-4 w-4" />
                          </button>
                        </form>
                        <button
                          type="button"
                          className={`${iconBtn} hover:text-amber-700`}
                          title="Restore this backup"
                          onClick={() => setRestoring(r)}
                        >
                          <History className="h-4 w-4" />
                        </button>
                      </>
                    ) : null}
                    {r.status !== 'running' ? (
                      <form
                        action={action}
                        onSubmit={(e) => {
                          if (!confirm(`Delete ${r.fileName}? This cannot be undone.`))
                            e.preventDefault();
                        }}
                      >
                        <input type="hidden" name="id" value={r.id} />
                        <input type="hidden" name="op" value="delete" />
                        <button
                          type="submit"
                          className={`${iconBtn} hover:text-red-600`}
                          title="Delete"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </form>
                    ) : null}
                  </div>
                </Td>
              </Tr>
            ))
          ) : (
            <EmptyRow cols={6}>
              No backups yet. The first runs tonight, or use “Back up now”.
            </EmptyRow>
          )}
        </tbody>
      </Table>

      <Dialog open={!!restoring} onOpenChange={(open) => !open && setRestoring(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Restore this backup?</DialogTitle>
            <DialogDescription>
              Every user, setting, payout log entry and synced record goes back to how it was on{' '}
              {restoring ? fmt(restoring.startedAt) : ''} ET. A backup of the current data is taken
              first, so you can undo this by restoring that one.
            </DialogDescription>
          </DialogHeader>
          <form
            action={(form) => {
              setRestoring(null);
              action(form);
            }}
            className="space-y-4"
          >
            <input type="hidden" name="id" value={restoring?.id ?? ''} />
            <input type="hidden" name="op" value="restore" />
            <div>
              <label htmlFor="confirm" className="mb-1.5 block text-sm font-medium text-gray-700">
                Type <span className="font-mono">RESTORE</span> to confirm
              </label>
              <Input id="confirm" name="confirm" autoComplete="off" required pattern="RESTORE" />
            </div>
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={() => setRestoring(null)}>
                Cancel
              </Button>
              <Button type="submit" variant="destructive">
                Restore
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
