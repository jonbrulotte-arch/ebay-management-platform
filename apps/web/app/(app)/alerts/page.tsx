import Link from 'next/link';
import { Check, Settings2, X } from 'lucide-react';
import { ALERT_CATEGORIES, alertCounts, listAlerts } from '@emp/ops';
import { EmptyRow, Page, Table, Td, Th, Tr } from '@/components/page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { can, requireUser } from '@/lib/auth';
import { db } from '@/lib/server';
import { cn, formatDateTime } from '@/lib/utils';
import { SelectAll, TickedCount } from '../onboarding/selection';
import { acknowledgeAlerts, closeAlerts } from './actions';

export const dynamic = 'force-dynamic';

const FORM = 'alerts';
const SEVERITY = {
  critical: { label: 'Critical', variant: 'destructive' },
  warning: { label: 'Warning', variant: 'warning' },
  info: { label: 'Notice', variant: 'default' },
} as const;

export default async function AlertsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; area?: string; ok?: string; error?: string }>;
}) {
  const user = await requireUser('alerts.view');
  const { view = 'open', area, ok, error } = await searchParams;
  const closed = view === 'closed';
  const category = area && area in ALERT_CATEGORIES ? area : undefined;
  const canManage = can(user, 'alerts.manage');
  const [alerts, counts] = await Promise.all([
    listAlerts(db(), { view: closed ? 'closed' : 'open', category, limit: closed ? 300 : 500 }),
    alertCounts(db()),
  ]);
  const href = (v: string, a?: string) =>
    `/alerts?view=${v}${a ? `&area=${encodeURIComponent(a)}` : ''}`;
  const back = href(view, category);

  return (
    <Page
      title="Alerts"
      description={
        <>
          Problems the platform found, from every area. Open now: {counts.critical} critical,{' '}
          {counts.warning} warnings, {counts.info} notices. An alert closes by itself when the next
          check no longer finds the problem.
        </>
      }
      notice={{ ok, error }}
      actions={
        canManage ? (
          <Link href="/alerts/settings" className={buttonVariants({ variant: 'outline' })}>
            <Settings2 className="h-4 w-4" />
            Email settings
          </Link>
        ) : null
      }
    >
      <nav className="flex flex-wrap gap-2 border-b border-gray-200 pb-3">
        {[
          { key: 'open', label: 'Open' },
          { key: 'closed', label: 'Closed' },
        ].map((t) => (
          <Link
            key={t.key}
            href={href(t.key, category)}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm font-medium',
              t.key === view ? 'bg-blue-600 text-white' : 'text-gray-700 hover:bg-gray-100',
            )}
          >
            {t.label}
          </Link>
        ))}
        <span className="mx-2 border-l border-gray-200" />
        <Link
          href={href(view)}
          className={cn(
            'rounded-md px-3 py-1.5 text-sm',
            !category ? 'bg-gray-200 font-medium text-gray-900' : 'text-gray-600 hover:bg-gray-100',
          )}
        >
          All areas
        </Link>
        {Object.entries(ALERT_CATEGORIES).map(([k, label]) => (
          <Link
            key={k}
            href={href(view, k)}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm',
              category === k
                ? 'bg-gray-200 font-medium text-gray-900'
                : 'text-gray-600 hover:bg-gray-100',
            )}
          >
            {label}
          </Link>
        ))}
      </nav>

      {canManage && !closed ? (
        <form id={FORM} className="flex flex-wrap items-center gap-3">
          <input type="hidden" name="back" value={back} />
          <TickedCount form={FORM} idle="Tick alerts to acknowledge or close them" />
          <Button type="submit" variant="outline" formAction={acknowledgeAlerts}>
            <Check className="h-4 w-4" />
            Acknowledge
          </Button>
          <Button type="submit" variant="outline" formAction={closeAlerts}>
            <X className="h-4 w-4" />
            Close
          </Button>
          <span className="text-xs text-gray-500">
            Acknowledged alerts stay open but leave the sidebar count.
          </span>
        </form>
      ) : null}

      <Table>
        <thead>
          <tr>
            {canManage && !closed ? (
              <Th className="w-10">
                <SelectAll form={FORM} />
              </Th>
            ) : null}
            <Th>Severity</Th>
            <Th>Area</Th>
            <Th>Alert</Th>
            <Th>First seen</Th>
            <Th>{closed ? 'Closed' : 'Last seen'}</Th>
          </tr>
        </thead>
        <tbody>
          {alerts.length ? (
            alerts.map((a) => {
              const sev = SEVERITY[a.severity as keyof typeof SEVERITY] ?? SEVERITY.info;
              return (
                <Tr key={a.id} className={a.acknowledgedAt && !closed ? 'text-gray-500' : ''}>
                  {canManage && !closed ? (
                    <Td>
                      <input
                        type="checkbox"
                        name="id"
                        value={a.id}
                        form={FORM}
                        aria-label={`Select ${a.title}`}
                        className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                      />
                    </Td>
                  ) : null}
                  <Td>
                    <Badge variant={sev.variant}>{sev.label}</Badge>
                  </Td>
                  <Td className="whitespace-nowrap">
                    {ALERT_CATEGORIES[a.category] ?? a.category}
                  </Td>
                  <Td>
                    {a.link ? (
                      <Link href={a.link} className="font-medium text-blue-600 hover:underline">
                        {a.title}
                      </Link>
                    ) : (
                      <span className="font-medium text-gray-900">{a.title}</span>
                    )}
                    {a.detail ? (
                      <div className="max-w-2xl text-xs text-gray-500">{a.detail}</div>
                    ) : null}
                    {a.acknowledgedAt && !closed ? (
                      <div className="text-xs text-gray-400">
                        Acknowledged {formatDateTime(a.acknowledgedAt)}
                      </div>
                    ) : null}
                  </Td>
                  <Td className="whitespace-nowrap">{formatDateTime(a.firstSeenAt)}</Td>
                  <Td className="whitespace-nowrap">
                    {closed ? formatDateTime(a.resolvedAt) : formatDateTime(a.lastSeenAt)}
                    {!closed && a.count > 1 ? (
                      <div className="text-xs text-gray-400">seen {a.count} times</div>
                    ) : null}
                  </Td>
                </Tr>
              );
            })
          ) : (
            <EmptyRow cols={canManage && !closed ? 6 : 5}>
              {closed ? 'No closed alerts.' : 'Nothing needs attention.'}
            </EmptyRow>
          )}
        </tbody>
      </Table>
    </Page>
  );
}
