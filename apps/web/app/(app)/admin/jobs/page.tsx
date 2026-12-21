import Link from 'next/link';
import { inArray } from 'drizzle-orm';
import { Play } from 'lucide-react';
import { appUser } from '@emp/db';
import { jobDef, jobHistory, jobStatuses } from '@emp/ops';
import { EmptyRow, Page, Table, Td, Th, Tr } from '@/components/page';
import { SubmitButton } from '@/components/form';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { can, requireUser } from '@/lib/auth';
import { db } from '@/lib/server';
import { formatDateTime } from '@/lib/utils';
import { runJobNow } from './actions';

export const dynamic = 'force-dynamic';

function duration(start: Date, end: Date | null): string {
  if (!end) return '';
  const s = Math.max(0, Math.round((end.getTime() - start.getTime()) / 1000));
  return s < 60
    ? `${s}s`
    : s < 3600
      ? `${Math.floor(s / 60)}m ${s % 60}s`
      : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

function StatusBadge({ status }: { status: string }) {
  if (status === 'ok') return <Badge variant="success">OK</Badge>;
  if (status === 'failed') return <Badge variant="destructive">Failed</Badge>;
  return <Badge variant="default">Running</Badge>;
}

export default async function JobsPage({
  searchParams,
}: {
  searchParams: Promise<{ job?: string; ok?: string; error?: string }>;
}) {
  const user = await requireUser('jobs.view');
  const { job, ok, error } = await searchParams;
  const canRun = can(user, 'jobs.run');
  const statuses = await jobStatuses(db());
  const selected = job ? jobDef(job) : undefined;
  const history = selected ? await jobHistory(db(), selected.name) : [];
  const userIds = [
    ...new Set(
      [...statuses.map((s) => s.last?.userId), ...history.map((h) => h.userId)].filter(
        (x): x is number => !!x,
      ),
    ),
  ];
  const names = new Map(
    userIds.length
      ? (
          await db()
            .select({ id: appUser.id, name: appUser.name, email: appUser.email })
            .from(appUser)
            .where(inArray(appUser.id, userIds))
        ).map((u) => [u.id, u.name || u.email])
      : [],
  );
  const by = (trigger: string, userId: number | null) =>
    trigger === 'manual' ? `Run now by ${names.get(userId ?? 0) ?? 'someone'}` : 'Schedule';

  return (
    <Page
      title="Scheduled jobs"
      description="What the platform does on its own, when each job last ran, and how it went. Times are US Eastern. A failing job raises an alert."
      notice={{ ok, error }}
    >
      <Table>
        <thead>
          <tr>
            <Th>Job</Th>
            <Th>Runs</Th>
            <Th>Last run</Th>
            <Th>Result</Th>
            <Th>Last success</Th>
            <Th />
          </tr>
        </thead>
        <tbody>
          {statuses.map(({ def, last, lastOk, failuresInARow, pendingRequest }) => (
            <Tr key={def.name}>
              <Td className="min-w-72">
                <Link
                  href={`/admin/jobs?job=${encodeURIComponent(def.name)}`}
                  className="font-medium text-blue-600 hover:underline"
                >
                  {def.label}
                </Link>
                <div className="text-xs text-gray-500">{def.description}</div>
              </Td>
              <Td className="whitespace-nowrap">{def.schedule}</Td>
              <Td className="whitespace-nowrap">
                {last ? (
                  <>
                    {formatDateTime(last.startedAt)}
                    <div className="text-xs text-gray-500">
                      {by(last.trigger, last.userId)}
                      {last.finishedAt ? ` · ${duration(last.startedAt, last.finishedAt)}` : ''}
                    </div>
                  </>
                ) : (
                  <span className="text-gray-400">Not yet</span>
                )}
              </Td>
              <Td>
                {last ? <StatusBadge status={last.status} /> : null}
                {failuresInARow > 1 ? (
                  <div className="text-xs text-red-700">{failuresInARow} failures in a row</div>
                ) : null}
                {last?.status === 'failed' && last.error ? (
                  <div className="mt-1 max-w-md text-xs text-gray-500">{last.error}</div>
                ) : null}
              </Td>
              <Td className="whitespace-nowrap">{lastOk ? formatDateTime(lastOk) : '—'}</Td>
              <Td className="text-right">
                {canRun && def.manual ? (
                  pendingRequest ? (
                    <span className="text-xs text-gray-500">Starting…</span>
                  ) : (
                    <form action={runJobNow}>
                      <input type="hidden" name="job" value={def.name} />
                      <SubmitButton variant="outline" size="sm" pending="Asking…">
                        <Play className="h-4 w-4" />
                        Run now
                      </SubmitButton>
                    </form>
                  )
                ) : null}
              </Td>
            </Tr>
          ))}
        </tbody>
      </Table>

      {selected ? (
        <Card>
          <CardHeader>
            <CardTitle>{selected.label}: recent runs</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <thead>
                <tr>
                  <Th>Started</Th>
                  <Th>By</Th>
                  <Th>Took</Th>
                  <Th>Result</Th>
                  <Th>Details</Th>
                </tr>
              </thead>
              <tbody>
                {history.length ? (
                  history.map((h) => (
                    <Tr key={h.id}>
                      <Td className="whitespace-nowrap">{formatDateTime(h.startedAt)}</Td>
                      <Td className="whitespace-nowrap">{by(h.trigger, h.userId)}</Td>
                      <Td>{duration(h.startedAt, h.finishedAt)}</Td>
                      <Td>
                        <StatusBadge status={h.status} />
                      </Td>
                      <Td className="max-w-xl text-xs break-words text-gray-600">
                        {h.error ?? h.summary ?? ''}
                      </Td>
                    </Tr>
                  ))
                ) : (
                  <EmptyRow cols={5}>No runs recorded yet.</EmptyRow>
                )}
              </tbody>
            </Table>
          </CardContent>
        </Card>
      ) : null}
    </Page>
  );
}
