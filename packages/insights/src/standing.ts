/** Seller standing: eBay's seller level and the not-as-described / not-received rates. */
import { desc, gte, lt } from 'drizzle-orm';
import { standingSnapshot, type Db } from '@emp/db';
import type {
  AnalyticsClient,
  ServiceMetric,
  ServiceMetricType,
  StandardsProfile,
} from '@emp/ebay';
import { syncAlerts, type AlertInput } from '@emp/ops';

export type StandingSnapshot = typeof standingSnapshot.$inferSelect;

export const LEVEL_LABELS: Record<string, string> = {
  TOP_RATED: 'Top Rated',
  ABOVE_STANDARD: 'Above Standard',
  BELOW_STANDARD: 'Below Standard',
};
const LEVEL_RANK: Record<string, number> = { BELOW_STANDARD: 0, ABOVE_STANDARD: 1, TOP_RATED: 2 };
export const levelLabel = (l: string | null | undefined) =>
  l ? (LEVEL_LABELS[l] ?? l.replace(/_/g, ' ').toLowerCase()) : 'Unknown';

export const SERVICE_METRIC_LABELS: Record<ServiceMetricType, string> = {
  ITEM_NOT_AS_DESCRIBED: 'Not as described',
  ITEM_NOT_RECEIVED: 'Not received',
};
/** Ratings eBay gives a rate against peers; HIGH and VERY_HIGH can limit selling. */
export const BAD_RATINGS = ['HIGH', 'VERY_HIGH'];

/** The US program (or eBay's default) for one cycle. */
export function mainProfile(
  profiles: StandardsProfile[],
  cycle: 'CURRENT' | 'PROJECTED',
): StandardsProfile | null {
  const inCycle = profiles.filter((p) => p.cycle === cycle);
  return (
    inCycle.find((p) => p.program === 'PROGRAM_US') ??
    inCycle.find((p) => p.defaultProgram) ??
    inCycle[0] ??
    null
  );
}

/**
 * The alerts a standing snapshot calls for. `recentLevels` are the CURRENT levels of the
 * snapshots of the last 30 days, so a drop from Top Rated stays open for a month.
 */
export function standingAlerts(
  profiles: StandardsProfile[],
  metrics: (ServiceMetric | null)[],
  recentLevels: (string | null)[],
): AlertInput[] {
  const out: AlertInput[] = [];
  const link = '/health';
  const current = mainProfile(profiles, 'CURRENT');
  const projected = mainProfile(profiles, 'PROJECTED');
  const level = current?.standardsLevel ?? null;
  if (level === 'BELOW_STANDARD') {
    out.push({
      key: 'standing:level',
      category: 'standing',
      severity: 'critical',
      title: 'Seller level is Below Standard',
      detail: 'eBay rates the account Below Standard: selling may be limited and fees are higher.',
      link,
    });
  } else if (level && level !== 'TOP_RATED' && recentLevels.includes('TOP_RATED')) {
    out.push({
      key: 'standing:level',
      category: 'standing',
      severity: 'warning',
      title: `Seller level dropped from Top Rated to ${levelLabel(level)}`,
      link,
    });
  }
  const pLevel = projected?.standardsLevel ?? null;
  if (pLevel && level && (LEVEL_RANK[pLevel] ?? 9) < (LEVEL_RANK[level] ?? 9)) {
    out.push({
      key: 'standing:projected',
      category: 'standing',
      severity: pLevel === 'BELOW_STANDARD' ? 'critical' : 'warning',
      title: `Projected to fall to ${levelLabel(pLevel)} at the next evaluation`,
      detail: projected?.evaluationDate
        ? `eBay's next evaluation: ${projected.evaluationDate.slice(0, 10)}.`
        : undefined,
      link,
    });
  }
  for (const m of metrics) {
    if (!m) continue;
    const bad = m.rows.filter((r) => r.rating && BAD_RATINGS.includes(r.rating));
    if (!bad.length) continue;
    const label = SERVICE_METRIC_LABELS[m.type];
    out.push({
      key: `standing:${m.type === 'ITEM_NOT_AS_DESCRIBED' ? 'inad' : 'inr'}`,
      category: 'standing',
      severity: 'warning',
      title: `"${label}" rate is high compared with similar sellers`,
      detail: bad
        .map(
          (r) =>
            `${r.dimension || 'Overall'}: ${pct(r.rate)} (peers ${pct(r.peerAverage)}, ${r.rating!.replace('_', ' ').toLowerCase()})`,
        )
        .join('; '),
      link,
    });
  }
  return out;
}

const pct = (v: number | null) => (v === null ? '?' : `${Number(v.toFixed(2))}%`);

export interface StandingDeps {
  db: Db;
  analytics: Pick<AnalyticsClient, 'standardsProfiles' | 'serviceMetric'>;
  now?: () => Date;
}

/** Daily: store eBay's standing and raise or resolve the standing alerts. */
export async function refreshStanding(deps: StandingDeps) {
  const now = deps.now?.() ?? new Date();
  const profiles = await deps.analytics.standardsProfiles();
  // Sellers without enough transactions get no customer service metrics: not an error.
  const metric = async (t: ServiceMetricType) => {
    try {
      return await deps.analytics.serviceMetric(t);
    } catch (e) {
      if ((e as { status?: number }).status === 404 || (e as { status?: number }).status === 204)
        return null;
      throw e;
    }
  };
  const notAsDescribed = await metric('ITEM_NOT_AS_DESCRIBED');
  const notReceived = await metric('ITEM_NOT_RECEIVED');
  const recent = await deps.db
    .select({ profiles: standingSnapshot.profiles })
    .from(standingSnapshot)
    .where(gte(standingSnapshot.takenAt, new Date(now.getTime() - 30 * 86_400_000)));
  const recentLevels = recent.map(
    (r) => mainProfile(r.profiles as StandardsProfile[], 'CURRENT')?.standardsLevel ?? null,
  );
  await deps.db
    .insert(standingSnapshot)
    .values({ takenAt: now, profiles, notAsDescribed, notReceived });
  const alerts = standingAlerts(profiles, [notAsDescribed, notReceived], recentLevels);
  await syncAlerts(deps.db, 'standing:', alerts, now);
  await deps.db
    .delete(standingSnapshot)
    .where(lt(standingSnapshot.takenAt, new Date(now.getTime() - 400 * 86_400_000)));
  return {
    level: mainProfile(profiles, 'CURRENT')?.standardsLevel ?? null,
    projected: mainProfile(profiles, 'PROJECTED')?.standardsLevel ?? null,
    alerts: alerts.length,
  };
}

export async function latestStanding(db: Db): Promise<StandingSnapshot | null> {
  const [row] = await db
    .select()
    .from(standingSnapshot)
    .orderBy(desc(standingSnapshot.takenAt))
    .limit(1);
  return row ?? null;
}

/** One row per day (the last snapshot of each), newest first, for the level history. */
export async function standingHistory(db: Db, days = 120): Promise<StandingSnapshot[]> {
  const rows = await db
    .select()
    .from(standingSnapshot)
    .where(gte(standingSnapshot.takenAt, new Date(Date.now() - days * 86_400_000)))
    .orderBy(desc(standingSnapshot.takenAt));
  const seen = new Set<string>();
  return rows.filter((r) => {
    const d = r.takenAt.toISOString().slice(0, 10);
    if (seen.has(d)) return false;
    seen.add(d);
    return true;
  });
}
