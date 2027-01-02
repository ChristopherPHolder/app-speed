import { Effect } from 'effect';
import { describe, expect, it } from 'vitest';

import { stepMetrics } from './step-metrics';

const lhr = (gatherMode: string, performance: number | null, audits: Record<string, number | undefined>) => ({
  gatherMode,
  lighthouseVersion: '13.6.0',
  environment: { hostUserAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/152.0.7000.1 Safari/537.36' },
  categories: { performance: { score: performance }, accessibility: { score: 0.9 } },
  audits: Object.fromEntries(
    Object.entries(audits).map(([id, numericValue]) => [id, { title: id, numericValue, score: 1 }]),
  ),
});
const measure = (steps: ReadonlyArray<unknown>) =>
  Effect.runPromise(stepMetrics([{ type: 'lighthouse', flowResult: { steps } }]));

describe('stepMetrics', () => {
  it('lists the values of every step, with the tools that measured them', async () => {
    const result = await measure([
      { name: 'Open shop', lhr: lhr('navigation', 0.71, { 'largest-contentful-paint': 2500.4, 'dom-size': 900 }) },
      { name: 'Open cart', lhr: lhr('timespan', 1, { 'total-blocking-time': 0, 'interaction-to-next-paint': 180 }) },
    ]);
    const [open, cart] = [
      { stepIndex: 0, stepName: 'Open shop', stepType: 'navigation' },
      { stepIndex: 1, stepName: 'Open cart', stepType: 'timespan' },
    ];
    expect(result).toEqual({
      values: [
        { ...open, metric: 'performance', value: 71 },
        { ...open, metric: 'accessibility', value: 90 },
        { ...open, metric: 'largest-contentful-paint', value: 2500.4 },
        { ...cart, metric: 'performance', value: 100 },
        { ...cart, metric: 'accessibility', value: 90 },
        // A measured zero is a value.
        { ...cart, metric: 'total-blocking-time', value: 0 },
        { ...cart, metric: 'interaction-to-next-paint', value: 180 },
      ],
      lighthouseVersion: '13.6.0',
      chromeVersion: '152.0.7000.1',
    });
  });

  it('leaves out missing values and the performance score of snapshots', async () => {
    const { values } = await measure([
      { name: 'Load', lhr: lhr('navigation', null, { 'largest-contentful-paint': undefined }) },
      { name: 'Menu', lhr: lhr('snapshot', 0.5, {}) },
    ]);
    expect(values.map(({ stepName, metric }) => [stepName, metric])).toEqual([
      ['Load', 'accessibility'],
      ['Menu', 'accessibility'],
    ]);
  });

  it('has no values for traces, and fails for an unreadable result', async () => {
    const trace = { type: 'trace', name: 'Trace', file: 'trace-1', sizeBytes: 1, durationMs: 1 } as const;
    expect(await Effect.runPromise(stepMetrics([trace]))).toEqual({
      values: [],
      lighthouseVersion: null,
      chromeVersion: null,
    });
    expect((await Effect.runPromiseExit(stepMetrics([{ type: 'lighthouse', flowResult: {} }])))._tag).toBe('Failure');
  });
});
