import type { Metadata } from 'next';
import Link from 'next/link';
import { desc, eq, lt } from 'drizzle-orm';
import { appUser, auditEvent } from '@emp/db';
import { EmptyRow, Page, Table, Td, Th, Tr } from '@/components/page';
import { requireUser } from '@/lib/auth';
import { db } from '@/lib/server';

export const metadata: Metadata = { title: 'Audit log' };
export const dynamic = 'force-dynamic';

const PAGE = 100;

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<{ before?: string }>;
}) {
  await requireUser('audit.view');
  const before = Number((await searchParams).before) || undefined;
  const rows = await db()
    .select({
      id: auditEvent.id,
      at: auditEvent.at,
      actor: auditEvent.actor,
      action: auditEvent.action,
      target: auditEvent.target,
      details: auditEvent.details,
      email: appUser.email,
    })
    .from(auditEvent)
    .leftJoin(appUser, eq(appUser.id, auditEvent.userId))
    .where(before ? lt(auditEvent.id, before) : undefined)
    .orderBy(desc(auditEvent.id))
    .limit(PAGE);

  return (
    <Page
      title="Audit log"
      description="Sign-ins, user and role changes, payout reports, backups and other changes."
    >
      <Table>
        <thead>
          <tr>
            <Th>When (ET)</Th>
            <Th>Who</Th>
            <Th>Action</Th>
            <Th>Target</Th>
            <Th>Details</Th>
          </tr>
        </thead>
        <tbody>
          {rows.length ? (
            rows.map((r) => (
              <Tr key={r.id}>
                <Td className="whitespace-nowrap text-gray-500">
                  {r.at.toLocaleString('en-US', { timeZone: 'America/New_York' })}
                </Td>
                <Td>{r.email ?? r.actor}</Td>
                <Td className="font-mono text-xs">{r.action}</Td>
                <Td className="max-w-64 truncate">{r.target ?? ''}</Td>
                <Td className="max-w-md">
                  {r.details ? (
                    <code
                      className="block truncate font-mono text-xs text-gray-500"
                      title={JSON.stringify(r.details)}
                    >
                      {JSON.stringify(r.details)}
                    </code>
                  ) : null}
                </Td>
              </Tr>
            ))
          ) : (
            <EmptyRow cols={5}>Nothing logged yet.</EmptyRow>
          )}
        </tbody>
      </Table>
      {rows.length === PAGE ? (
        <Link
          href={`/admin/audit?before=${rows.at(-1)!.id}`}
          className="text-sm text-blue-600 hover:underline"
        >
          Older →
        </Link>
      ) : null}
    </Page>
  );
}
