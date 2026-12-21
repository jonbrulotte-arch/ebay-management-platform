import Link from 'next/link';
import type { ServiceMetric, StandardsProfile } from '@emp/ebay';
import {
  BAD_RATINGS,
  latestStanding,
  levelLabel,
  mainProfile,
  SERVICE_METRIC_LABELS,
  standingHistory,
} from '@emp/insights';
import { EmptyRow, Page, Table, Td, Th, Tr } from '@/components/page';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { can, requireUser } from '@/lib/auth';
import { db } from '@/lib/server';
import { formatDate, formatDateTime } from '@/lib/utils';

export const dynamic = 'force-dynamic';

function LevelBadge({ level }: { level: string | null | undefined }) {
  const variant =
    level === 'TOP_RATED' ? 'success' : level === 'BELOW_STANDARD' ? 'destructive' : 'default';
  return (
    <Badge variant={level ? variant : 'secondary'} className="px-3 py-1 text-sm">
      {levelLabel(level)}
    </Badge>
  );
}

function RatingBadge({ rating }: { rating: string | null }) {
  if (!rating) return <span className="text-gray-400">—</span>;
  const label = rating.replace(/_/g, ' ').toLowerCase();
  return (
    <Badge variant={BAD_RATINGS.includes(rating) ? 'destructive' : 'success'}>
      {label[0]!.toUpperCase() + label.slice(1)}
    </Badge>
  );
}

const num = (v: number | null, suffix = '') =>
  v === null ? '—' : `${Number(v.toFixed(2)).toLocaleString('en-US')}${suffix}`;
const metricLabel = (key: string) =>
  key
    .toLowerCase()
    .split('_')
    .join(' ')
    .replace(/^./, (c) => c.toUpperCase());

function ProfileCard({ title, profile }: { title: string; profile: StandardsProfile | null }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        <LevelBadge level={profile?.standardsLevel} />
        <div className="text-sm text-gray-500">
          {profile?.evaluationDate
            ? `${title === 'Current level' ? 'Evaluated' : 'Next evaluation'} ${formatDate(profile.evaluationDate)}`
            : profile
              ? ''
              : 'eBay gave no level for this cycle.'}
        </div>
      </CardContent>
    </Card>
  );
}

export default async function HealthPage() {
  const user = await requireUser('health.view');
  const [latest, history] = await Promise.all([latestStanding(db()), standingHistory(db())]);
  const profiles = (latest?.profiles ?? []) as StandardsProfile[];
  const current = mainProfile(profiles, 'CURRENT');
  const projected = mainProfile(profiles, 'PROJECTED');
  const service = [latest?.notAsDescribed, latest?.notReceived].filter(Boolean) as ServiceMetric[];
  // Days the level changed, oldest change last.
  const changes = history.filter((h, i) => {
    const next = history[i + 1];
    const lvl = (s: typeof h) =>
      mainProfile(s.profiles as StandardsProfile[], 'CURRENT')?.standardsLevel ?? null;
    return !next || lvl(h) !== lvl(next);
  });

  return (
    <Page
      title="Account health"
      description={
        <>
          eBay&apos;s seller level for the account and how its not-as-described and not-received
          rates compare with similar sellers. Read daily
          {latest ? `; last read ${formatDateTime(latest.takenAt)}` : ''}. A drop raises an alert.
        </>
      }
    >
      {!latest ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-gray-500">
            Nothing read from eBay yet. The Seller standing job runs daily at 6:20 AM
            {can(user, 'jobs.run') ? (
              <>
                {', or start it now from '}
                <Link href="/admin/jobs" className="text-blue-600 hover:underline">
                  Scheduled jobs
                </Link>
              </>
            ) : null}
            .
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2">
            <ProfileCard title="Current level" profile={current} />
            <ProfileCard title="Projected level" profile={projected} />
          </div>

          <Card>
            <CardHeader>
              <CardTitle>Seller standards</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <thead>
                  <tr>
                    <Th>Measure</Th>
                    <Th className="text-right">Yours</Th>
                    <Th className="text-right">Count</Th>
                    <Th className="text-right">eBay&apos;s limit</Th>
                    <Th>Level</Th>
                    <Th>Period</Th>
                  </tr>
                </thead>
                <tbody>
                  {current?.metrics.length ? (
                    current.metrics.map((m) => {
                      const rate = /RATE/.test(m.key);
                      return (
                        <Tr key={m.key}>
                          <Td>{m.name ?? metricLabel(m.key)}</Td>
                          <Td className="text-right">{num(m.value, rate ? '%' : '')}</Td>
                          <Td className="text-right whitespace-nowrap">
                            {m.numerator !== null && m.denominator !== null
                              ? `${m.numerator} of ${m.denominator}`
                              : '—'}
                          </Td>
                          <Td className="text-right">{num(m.threshold, rate ? '%' : '')}</Td>
                          <Td>{m.level ? levelLabel(m.level) : '—'}</Td>
                          <Td className="whitespace-nowrap text-gray-500">
                            {m.lookbackStart
                              ? `${formatDate(m.lookbackStart)} – ${formatDate(m.lookbackEnd)}`
                              : '—'}
                          </Td>
                        </Tr>
                      );
                    })
                  ) : (
                    <EmptyRow cols={6}>eBay gave no measures for the current cycle.</EmptyRow>
                  )}
                </tbody>
              </Table>
            </CardContent>
          </Card>

          {(['ITEM_NOT_AS_DESCRIBED', 'ITEM_NOT_RECEIVED'] as const).map((type) => {
            const m = service.find((s) => s.type === type);
            return (
              <Card key={type}>
                <CardHeader>
                  <CardTitle>{SERVICE_METRIC_LABELS[type]} rate</CardTitle>
                  <div className="text-sm text-gray-500">
                    {m?.startDate ? `${formatDate(m.startDate)} – ${formatDate(m.endDate)}. ` : ''}
                    Compared with sellers of similar items. A high rating can limit selling.
                  </div>
                </CardHeader>
                <CardContent>
                  <Table>
                    <thead>
                      <tr>
                        <Th>Group</Th>
                        <Th className="text-right">Your rate</Th>
                        <Th className="text-right">Similar sellers</Th>
                        <Th>Rating</Th>
                        <Th className="text-right">Cases</Th>
                        <Th className="text-right">Sales</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {m?.rows.length ? (
                        m.rows.map((r, i) => (
                          <Tr key={`${r.dimensionKey}-${r.dimension}-${i}`}>
                            <Td>{r.dimension || 'Overall'}</Td>
                            <Td className="text-right">{num(r.rate, '%')}</Td>
                            <Td className="text-right">{num(r.peerAverage, '%')}</Td>
                            <Td>
                              <RatingBadge rating={r.rating} />
                            </Td>
                            <Td className="text-right">{num(r.count)}</Td>
                            <Td className="text-right">{num(r.transactions)}</Td>
                          </Tr>
                        ))
                      ) : (
                        <EmptyRow cols={6}>
                          eBay has no rating for this yet (it needs enough sales in a group).
                        </EmptyRow>
                      )}
                    </tbody>
                  </Table>
                </CardContent>
              </Card>
            );
          })}

          <Card>
            <CardHeader>
              <CardTitle>Level history</CardTitle>
              <div className="text-sm text-gray-500">
                The days the level changed, last 120 days.
              </div>
            </CardHeader>
            <CardContent>
              <Table>
                <thead>
                  <tr>
                    <Th>Date</Th>
                    <Th>Level</Th>
                    <Th>Projected</Th>
                  </tr>
                </thead>
                <tbody>
                  {changes.map((h) => {
                    const p = h.profiles as StandardsProfile[];
                    return (
                      <Tr key={h.id}>
                        <Td>{formatDate(h.takenAt)}</Td>
                        <Td>{levelLabel(mainProfile(p, 'CURRENT')?.standardsLevel)}</Td>
                        <Td>{levelLabel(mainProfile(p, 'PROJECTED')?.standardsLevel)}</Td>
                      </Tr>
                    );
                  })}
                </tbody>
              </Table>
            </CardContent>
          </Card>
        </>
      )}
    </Page>
  );
}
