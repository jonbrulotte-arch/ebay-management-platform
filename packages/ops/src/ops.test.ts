import { describe, expect, it } from 'vitest';
import { alertEmailHtml, easternClock, normalizeAlertSettings } from './alerts';
import { jobDefs, summarize } from './jobs';
import { isEbayConnectionError } from './run';

describe('ops helpers', () => {
  it('normalizes alert settings', () => {
    expect(normalizeAlertSettings(null)).toEqual({
      recipients: [],
      emailCritical: true,
      digestHour: 7,
    });
    expect(
      normalizeAlertSettings({
        recipients: ['a@x.com', 'nope'],
        emailCritical: false,
        digestHour: 25,
      }),
    ).toEqual({ recipients: ['a@x.com'], emailCritical: false, digestHour: null });
  });

  it('reads the Eastern clock', () => {
    expect(easternClock(new Date('2026-07-01T03:30:00Z'))).toEqual({
      date: '2026-06-30',
      hour: 23,
    });
    expect(easternClock(new Date('2026-12-21T12:00:00Z'))).toEqual({ date: '2026-12-21', hour: 7 });
  });

  it('escapes alert emails', () => {
    const html = alertEmailHtml(
      'H',
      'I',
      [
        {
          severity: 'warning',
          category: 'returns',
          title: '<b>x</b>',
          detail: 'a & b',
          link: '/r',
          firstSeenAt: new Date(),
        },
      ],
      'http://h',
    );
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(html).toContain('a &amp; b');
    expect(html).toContain('href="http://h/r"');
  });

  it('summarizes job results and spots eBay sign-in failures', () => {
    expect(summarize(undefined)).toBeNull();
    expect(summarize({ a: 1 })).toBe('{"a":1}');
    expect(isEbayConnectionError(new Error('eBay account not connected. Open…'))).toBe(true);
    expect(isEbayConnectionError(new Error('timeout'))).toBe(false);
    expect(new Set(jobDefs().map((j) => j.name)).size).toBe(jobDefs().length);
  });
});
