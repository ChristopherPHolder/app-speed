import type { CronSeriesPoint } from './api/cron-audit-api.service';
import { formatMetric, intervalLabel, isImprovement, runsLabel, stateOf, untilLabel } from './cron-format';
import { chartMarkers, chartPoints } from './cron-series';
import { check, cronAudit, NOW, pausedCronAudit, points } from './testing/cron-audit.fixtures';

describe('Cron Audit labels', () => {
  it('formats values by their unit', () => {
    expect(formatMetric('score', 70.6)).toBe('71');
    expect(formatMetric('ms', 181.7)).toBe('182 ms');
    expect(formatMetric('ms', 2400)).toBe('2.40 s');
    expect(formatMetric('unitless', 0.2249)).toBe('0.22');
  });

  it('knows which direction is good', () => {
    expect(isImprovement('score', 'UP')).toBe(true);
    expect(isImprovement('score', 'DOWN')).toBe(false);
    expect(isImprovement('ms', 'UP')).toBe(false);
    expect(isImprovement('unitless', 'DOWN')).toBe(true);
  });

  it('names intervals and waiting times', () => {
    expect([1, 6, 24, 36, 72].map(intervalLabel)).toEqual([
      'Every hour',
      'Every 6 hours',
      'Every day',
      'Every 36 hours',
      'Every 3 days',
    ]);
    const until = (minutes: number) => untilLabel(new Date(NOW + minutes * 60_000).toISOString(), NOW);
    expect([-5, 20, 125, 60 * 72].map(until)).toEqual(['now', 'in 20 min', 'in 2 h', 'in 3 days']);
  });

  it('tells a pause after failures from one by a person', () => {
    expect(stateOf(cronAudit, NOW)).toMatchObject({ label: 'Active · next in 2 h', tone: 'success' });
    expect(stateOf({ ...cronAudit, lastCheck: check(0, 'RUNNING') }, NOW)).toMatchObject({ busy: true });
    expect(stateOf(pausedCronAudit, NOW)).toMatchObject({ label: 'Paused after failures', tone: 'error' });
    expect(stateOf({ ...pausedCronAudit, pauseReason: 'USER' }, NOW)).toMatchObject({ label: 'Paused' });
  });

  it('counts the runs that succeeded', () => {
    expect([check(0), check(0, 'FAILURE'), check(0, 'RUNNING')].map(runsLabel)).toEqual(['3 of 3', '0 of 3', '1 of 3']);
  });
});

describe('Cron Audit chart', () => {
  it('leaves gaps for failed checks and for metrics that were not measured', () => {
    const chart = chartPoints(points, 'interaction-to-next-paint');
    expect(chart[14]).toMatchObject({ value: null, failed: true });
    expect(chartPoints(points, 'seo')[0]).toMatchObject({ value: null, failed: false });
    expect(chart.at(-1)).toMatchObject({ value: 188 });
  });

  it('marks new tools and journeys between two checks, also across a failed one', () => {
    const point = (day: number, changes: Partial<CronSeriesPoint> = {}): CronSeriesPoint => ({
      ...points[0],
      dueAt: new Date(2026, 8, day).toISOString(),
      ...changes,
    });
    const markers = chartMarkers([
      point(1),
      point(2, { chromeVersion: '152.0.9999.9' }),
      point(3, { status: 'FAILURE', lighthouseVersion: null, chromeVersion: null }),
      point(4, { lighthouseVersion: '13.6.0', chromeVersion: '153.0.0.0' }),
      point(5, { lighthouseVersion: '13.6.0', chromeVersion: '153.0.0.0', journeyId: 'journey-2' }),
    ]);
    expect(markers).toEqual([
      { at: new Date(2026, 8, 3).getTime(), label: 'Lighthouse 13.6, Chrome 153' },
      { at: new Date(2026, 8, 4, 12).getTime(), label: 'New journey' },
    ]);
  });
});
