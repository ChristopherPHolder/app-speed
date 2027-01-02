import { Schema } from 'effect';
import { describe, expect, it } from 'vitest';

import {
  cronRunsPerMonth,
  CronSettingsSchema,
  DEFAULT_CRON_SETTINGS,
  hoursUntilPause,
  metricTrend,
  nextCheckStep,
  nextDueAt,
  summarizeSamples,
  type MetricValue,
  type SampleState,
} from './index';

const states = (letters: string) =>
  [...letters].map((letter): SampleState => (letter === 's' ? 'SUCCESS' : letter === 'f' ? 'FAILURE' : 'PENDING'));

describe('Cron Audit settings', () => {
  const isValid = Schema.is(CronSettingsSchema);

  it('accepts whole hours up to a week, odd sample counts and up to ten failures', () => {
    for (const intervalHours of [1, 5, 168]) expect(isValid({ ...DEFAULT_CRON_SETTINGS, intervalHours })).toBe(true);
    for (const intervalHours of [0, 1.5, 169, NaN])
      expect(isValid({ ...DEFAULT_CRON_SETTINGS, intervalHours })).toBe(false);
    for (const samples of [0, 2, 9]) expect(isValid({ ...DEFAULT_CRON_SETTINGS, samples })).toBe(false);
    for (const pauseAfterFailures of [0, 11])
      expect(isValid({ ...DEFAULT_CRON_SETTINGS, pauseAfterFailures })).toBe(false);
  });

  it('explains the cost and the pause of a schedule', () => {
    expect(cronRunsPerMonth(DEFAULT_CRON_SETTINGS)).toBe(365);
    expect(hoursUntilPause(DEFAULT_CRON_SETTINGS)).toBe(12);
    expect(hoursUntilPause({ ...DEFAULT_CRON_SETTINGS, pauseAfterFailures: 1 })).toBe(0);
  });
});

describe('nextCheckStep', () => {
  it.each([
    [1, '', 'START_SAMPLE'],
    [1, 'p', 'WAIT'],
    [1, 's', 'SUCCEED'],
    [1, 'f', 'FAIL'],
    [3, 's', 'START_SAMPLE'],
    [3, 'sf', 'START_SAMPLE'],
    [3, 'ff', 'FAIL'],
    [3, 'sfp', 'WAIT'],
    [3, 'sfs', 'SUCCEED'],
    [3, 'sff', 'FAIL'],
    [5, 'ffs', 'START_SAMPLE'],
    [5, 'fff', 'FAIL'],
    [5, 'ffsss', 'SUCCEED'],
    [7, 'fffs', 'START_SAMPLE'],
    [7, 'ffff', 'FAIL'],
    [7, 'fffssss', 'SUCCEED'],
  ] as const)('with %i planned and "%s" it does %s', (planned, samples, step) => {
    expect(nextCheckStep(planned, states(samples))).toBe(step);
  });
});

describe('nextDueAt', () => {
  const at = (time: string) => new Date(`2027-01-02T${time}:00.000Z`);

  it('keeps the anchor when a check starts late', () => {
    expect(nextDueAt(at('06:00'), 6, at('06:00'))).toEqual(at('12:00'));
    expect(nextDueAt(at('06:00'), 6, at('06:04'))).toEqual(at('12:00'));
  });

  it('skips the slots an outage missed', () => {
    expect(nextDueAt(at('01:00'), 2, at('08:30'))).toEqual(at('09:00'));
    expect(nextDueAt(at('01:00'), 2, at('09:00'))).toEqual(at('11:00'));
  });

  it('stays ahead of a clock that went backwards', () => {
    expect(nextDueAt(at('06:00'), 1, at('05:00'))).toEqual(at('07:00'));
  });
});

describe('summarizeSamples', () => {
  const step = { stepIndex: 0, stepName: 'Open page', stepType: 'navigation' };
  const values = (sample: Partial<Record<MetricValue['metric'], number>>): MetricValue[] =>
    Object.entries(sample).map(([metric, value]) => ({ ...step, metric: metric as MetricValue['metric'], value }));

  it('takes the median per metric and ignores an outlier', () => {
    const { metrics } = summarizeSamples(
      5,
      [2971, 2052, 3003, 3017, 3002].map((lcp) => values({ 'largest-contentful-paint': lcp })),
    );
    expect(metrics).toEqual([
      { ...step, metric: 'largest-contentful-paint', median: 3002, min: 2052, max: 3017, sampleCount: 5 },
    ]);
  });

  it('averages the two middle values when a sample failed', () => {
    expect(summarizeSamples(3, [values({ performance: 60 }), values({ performance: 70 })]).metrics[0].median).toBe(65);
  });

  it('leaves out metrics that a minority measured, and keeps a real zero', () => {
    const { metrics } = summarizeSamples(3, [
      values({ 'total-blocking-time': 0, 'interaction-to-next-paint': 90 }),
      values({ 'total-blocking-time': 0 }),
      values({ 'total-blocking-time': 0 }),
    ]);
    expect(metrics).toEqual([expect.objectContaining({ metric: 'total-blocking-time', median: 0, sampleCount: 3 })]);
  });

  it('represents the check by the sample closest to all medians, the earliest when equal', () => {
    const closest = summarizeSamples(3, [
      values({ performance: 40, 'largest-contentful-paint': 2500 }),
      values({ performance: 69, 'largest-contentful-paint': 2450 }),
      values({ performance: 70, 'largest-contentful-paint': 4000 }),
    ]);
    expect(closest.representative).toBe(1);
    expect(summarizeSamples(3, [values({ seo: 90 }), values({ seo: 90 })]).representative).toBe(0);
    expect(summarizeSamples(1, [[]])).toEqual({ metrics: [], representative: 0 });
  });

  it('keeps steps with the same position but another name apart', () => {
    const other = { ...step, stepName: 'Other', metric: 'seo', value: 80 } as const;
    expect(summarizeSamples(1, [[...values({ seo: 90 }), other]]).metrics).toHaveLength(2);
  });
});

describe('metricTrend', () => {
  const points = (values: ReadonlyArray<number | null>, baseline = 'a') => values.map((value) => ({ value, baseline }));
  const steady = [200, 210, 190, 205, 195, 200, 210, 190, 205, 195];

  it('learns until ten earlier checks exist', () => {
    expect(metricTrend('total-blocking-time', [])).toEqual({ range: null, change: null, earlierChecks: 0 });
    expect(metricTrend('total-blocking-time', points([...steady.slice(1), 900, 900]))).toEqual({
      range: null,
      change: null,
      earlierChecks: 9,
    });
  });

  it('reports a change only when the last two checks are outside on the same side', () => {
    const trend = (...latest: number[]) => metricTrend('total-blocking-time', points([...steady, ...latest]));
    expect(trend(200, 200)).toMatchObject({ range: { low: 150, high: 250 }, change: null });
    expect(trend(200, 300).change).toBeNull();
    expect(trend(300, 200).change).toBeNull();
    expect(trend(100, 300).change).toBeNull();
    expect(trend(260, 300).change).toBe('UP');
    expect(trend(140, 100).change).toBe('DOWN');
  });

  it('uses a minimum that fits the unit, within the limits of a score', () => {
    expect(metricTrend('cumulative-layout-shift', points(Array(12).fill(0))).range).toEqual({ low: 0, high: 0.02 });
    expect(metricTrend('performance', points(Array(12).fill(99))).range).toEqual({ low: 99 * 0.95, high: 100 });
  });

  it('skips gaps and starts over when the journey or the tools change', () => {
    const gaps = points([...steady.flatMap((value) => [value, null]), 300, null, 300]);
    expect(metricTrend('total-blocking-time', gaps)).toMatchObject({ change: 'UP', earlierChecks: 10 });
    const updated = [...points([...steady, 200]), ...points([300, 300, 300], 'b')];
    expect(metricTrend('total-blocking-time', updated)).toEqual({ range: null, change: null, earlierChecks: 1 });
  });

  it('considers the twenty most recent earlier checks', () => {
    const shifted = points([...Array(30).fill(1000), ...Array(22).fill(200)]);
    expect(metricTrend('total-blocking-time', shifted).range).toEqual({ low: 150, high: 250 });
  });
});
