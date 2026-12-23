/** Alerts, alert emails and the job run log (TEST_DATABASE_URL). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { alert, createDb, jobRequest, jobRun, type Db } from '@emp/db';
import { freshTestDatabase } from '@emp/db/testing';
import type { MailMessage } from '@emp/mail';
import {
  acknowledgeAlert,
  alertCounts,
  closeAlert,
  listAlerts,
  pruneAlerts,
  raiseAlert,
  saveAlertSettings,
  sendAlertEmails,
  syncAlerts,
} from './alerts';
import {
  claimJobRequests,
  closeAbandonedRuns,
  jobStatuses,
  pruneJobRuns,
  requestJobRun,
  startJobRun,
} from './jobs';
import { runRecordedJob } from './run';

const base = process.env.TEST_DATABASE_URL;

describe.skipIf(!base)('ops (integration)', () => {
  let db: Db;
  let close: () => Promise<void>;

  beforeAll(async () => {
    const c = createDb(await freshTestDatabase(base!, 'ops'), { max: 2 });
    db = c.db;
    close = () => c.sql.end();
  });
  afterAll(async () => close?.());

  it('keeps one open alert per condition, and escalates', async () => {
    const a = { key: 'x:1', category: 'listings', severity: 'warning' as const, title: 'One' };
    expect((await raiseAlert(db, a)).created).toBe(true);
    expect((await raiseAlert(db, { ...a, title: 'One again' })).created).toBe(false);
    let [row] = await db.select().from(alert);
    expect(row).toMatchObject({ count: 2, title: 'One again', severity: 'warning' });
    await acknowledgeAlert(db, row!.id, 1);
    expect((await alertCounts(db)).unacknowledged).toBe(0);
    await raiseAlert(db, { ...a, severity: 'critical' });
    [row] = await db.select().from(alert);
    expect(row).toMatchObject({ severity: 'critical', acknowledgedAt: null });
    expect(await alertCounts(db)).toMatchObject({ critical: 1, unacknowledged: 1 });
  });

  it('syncs a whole check: new ones open, gone ones close', async () => {
    const mk = (k: string) => ({
      key: `check:${k}`,
      category: 'listings',
      severity: 'info' as const,
      title: k,
    });
    expect(await syncAlerts(db, 'check:', [mk('a'), mk('b')])).toMatchObject({
      created: 2,
      resolved: 0,
    });
    expect(await syncAlerts(db, 'check:', [mk('b')])).toMatchObject({ created: 0, resolved: 1 });
    const open = await listAlerts(db, { view: 'open' });
    expect(open.map((o) => o.key).sort()).toEqual(['check:b', 'x:1']);
    await syncAlerts(db, 'check:', []);
    expect((await listAlerts(db, { view: 'open' })).map((o) => o.key)).toEqual(['x:1']);
  });

  it('emails critical alerts at once and a daily digest of the rest', async () => {
    const sent: MailMessage[] = [];
    let now = new Date('2026-12-21T11:30:00Z'); // 6:30 ET, before the 7:00 digest
    const deps = {
      db,
      send: async (m: MailMessage) => void sent.push(m),
      baseUrl: 'http://x/',
      now: () => now,
    };
    expect(await sendAlertEmails(deps)).toEqual({ status: 'skipped', reason: 'no recipients' });
    await saveAlertSettings(db, {
      recipients: ['ops@example.com'],
      emailCritical: true,
      digestHour: 7,
    });
    await raiseAlert(db, {
      key: 'd:1',
      category: 'returns',
      severity: 'warning',
      title: 'New return',
      link: '/returns',
    });
    expect(await sendAlertEmails(deps)).toEqual({ status: 'done', critical: 1, digest: 0 });
    expect(sent[0]!.subject).toBe('eBay platform alert: One');
    expect(await sendAlertEmails(deps)).toEqual({ status: 'done', critical: 0, digest: 0 });
    now = new Date('2026-12-21T12:05:00Z'); // 7:05 ET
    expect(await sendAlertEmails(deps)).toEqual({ status: 'done', critical: 0, digest: 1 });
    expect(sent[1]!.html).toContain('http://x/returns');
    expect(await sendAlertEmails(deps)).toEqual({ status: 'done', critical: 0, digest: 0 });
    expect(await sendAlertEmails({ ...deps, send: null })).toMatchObject({ status: 'skipped' });
  });

  it('records job runs and alerts on failures', async () => {
    await expect(
      runRecordedJob(db, 'onboarding', { trigger: 'schedule' }, async () => ({ picked: 3 })),
    ).resolves.toEqual({ picked: 3 });
    for (let i = 0; i < 3; i++) {
      await expect(
        runRecordedJob(db, 'onboarding', { trigger: 'schedule' }, async () => {
          throw new Error('eBay account not connected. Open the web app and click "Connect eBay".');
        }),
      ).rejects.toThrow(/not connected/);
    }
    const open = await listAlerts(db, { view: 'open' });
    expect(open.find((a) => a.key === 'job:onboarding')).toMatchObject({
      severity: 'critical',
      count: 3,
    });
    expect(open.find((a) => a.key === 'ebay:connection')).toBeTruthy();
    const status = (await jobStatuses(db)).find((s) => s.def.name === 'onboarding')!;
    expect(status).toMatchObject({ failuresInARow: 3 });
    expect(status.last!.status).toBe('failed');
    expect(status.lastOk).toBeInstanceOf(Date);

    await runRecordedJob(db, 'onboarding', { trigger: 'manual', userId: 1 }, async () => 'ok', {
      usesEbay: true,
    });
    const keys = (await listAlerts(db, { view: 'open' })).map((a) => a.key);
    expect(keys).not.toContain('job:onboarding');
    expect(keys).not.toContain('ebay:connection');
  });

  it('queues Run now once, and closes runs a stopped worker left open', async () => {
    expect(await requestJobRun(db, 'salsify-sync', 1)).toBe(true);
    expect(await requestJobRun(db, 'salsify-sync', 2)).toBe(false);
    await expect(requestJobRun(db, 'payout-report', 1)).rejects.toThrow(/only run on its schedule/);
    expect((await jobStatuses(db)).find((s) => s.def.name === 'salsify-sync')!.pendingRequest).toBe(
      true,
    );
    expect(await claimJobRequests(db)).toEqual([{ job: 'salsify-sync', userId: 1 }]);
    expect(await claimJobRequests(db)).toEqual([]);
    await startJobRun(db, 'backup');
    expect(await closeAbandonedRuns(db)).toBe(1);
    const a = (await listAlerts(db, { view: 'open' }))[0]!;
    await closeAlert(db, a.id, 1);
    expect((await listAlerts(db, { view: 'closed' })).map((x) => x.id)).toContain(a.id);
  });

  it('keeps an alert closed by hand quiet until its condition clears or gets worse', async () => {
    const a = { key: 'q:1', category: 'listings', severity: 'warning' as const, title: 'Q' };
    await syncAlerts(db, 'q:', [a]);
    const [open] = await listAlerts(db, { view: 'open' }).then((r) =>
      r.filter((x) => x.key === 'q:1'),
    );
    await closeAlert(db, open!.id, 1);
    await syncAlerts(db, 'q:', [a]);
    expect((await listAlerts(db, { view: 'open' })).some((x) => x.key === 'q:1')).toBe(false);
    // Worse: raised again.
    await syncAlerts(db, 'q:', [{ ...a, severity: 'critical' }]);
    const again = (await listAlerts(db, { view: 'open' })).filter((x) => x.key === 'q:1');
    expect(again).toHaveLength(1);
    await closeAlert(db, again[0]!.id, 1);
    // Cleared, then back: raised again.
    await syncAlerts(db, 'q:', []);
    await syncAlerts(db, 'q:', [a]);
    expect((await listAlerts(db, { view: 'open' })).filter((x) => x.key === 'q:1')).toHaveLength(1);
  });

  it('prunes old closed alerts, job runs and picked requests', async () => {
    const now = new Date('2026-12-21T12:00:00Z');
    const old = new Date('2026-01-01T00:00:00Z');
    const [a] = await db
      .insert(alert)
      .values({
        key: 'prune:old',
        category: 'jobs',
        severity: 'info',
        title: 'old',
        resolvedAt: old,
      })
      .returning();
    const [b] = await db
      .insert(alert)
      .values({
        key: 'prune:new',
        category: 'jobs',
        severity: 'info',
        title: 'new',
        resolvedAt: now,
      })
      .returning();
    await db.insert(jobRun).values({ job: 'prune-test', trigger: 'schedule', startedAt: old });
    await db.insert(jobRequest).values({ job: 'prune-test', pickedAt: old });
    await pruneAlerts(db, now);
    await pruneJobRuns(db, now);
    const keys = (await db.select({ id: alert.id }).from(alert)).map((r) => r.id);
    expect(keys).not.toContain(a!.id);
    expect(keys).toContain(b!.id);
    const runs = await db.select().from(jobRun);
    expect(runs.filter((r) => r.job === 'prune-test')).toHaveLength(0);
    const reqs = await db.select().from(jobRequest);
    expect(reqs.filter((r) => r.job === 'prune-test')).toHaveLength(0);
  });
});
