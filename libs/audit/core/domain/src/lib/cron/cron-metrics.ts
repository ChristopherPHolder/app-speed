import { Schema } from 'effect';

import { majorityOf } from './cron-check';

type MetricUnit = 'score' | 'ms' | 'unitless';

/** The metrics a Cron Audit charts, in display order. */
export const CRON_METRICS = {
  performance: { label: 'Performance', unit: 'score' },
  'largest-contentful-paint': { label: 'LCP', unit: 'ms' },
  'interaction-to-next-paint': { label: 'INP', unit: 'ms' },
  'cumulative-layout-shift': { label: 'CLS', unit: 'unitless' },
  'total-blocking-time': { label: 'TBT', unit: 'ms' },
  'first-contentful-paint': { label: 'FCP', unit: 'ms' },
  'speed-index': { label: 'Speed Index', unit: 'ms' },
  interactive: { label: 'TTI', unit: 'ms' },
  accessibility: { label: 'Accessibility', unit: 'score' },
  'best-practices': { label: 'Best practices', unit: 'score' },
  seo: { label: 'SEO', unit: 'score' },
} as const satisfies Record<string, { readonly label: string; readonly unit: MetricUnit }>;
export type CronMetric = keyof typeof CRON_METRICS;
export const cronMetrics = Object.keys(CRON_METRICS) as ReadonlyArray<CronMetric>;
export const CronMetricSchema = Schema.Literals(cronMetrics);

/** A measured part of a journey. Its name is part of its identity: another journey can have another step there. */
export interface CronStep {
  readonly stepIndex: number;
  readonly stepName: string;
  /** How it was measured, for example `navigation` or `timespan`. */
  readonly stepType: string;
}

export interface MetricValue extends CronStep {
  readonly metric: CronMetric;
  readonly value: number;
}

/** What one audit run measured, and with which tools. */
export interface RunMetrics {
  readonly values: ReadonlyArray<MetricValue>;
  readonly lighthouseVersion: string | null;
  readonly chromeVersion: string | null;
}

export interface MetricSummary extends CronStep {
  readonly metric: CronMetric;
  readonly median: number;
  readonly min: number;
  readonly max: number;
  readonly sampleCount: number;
}

export const median = (values: ReadonlyArray<number>) => {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

const metricKey = ({ stepIndex, stepName, metric }: MetricValue) => JSON.stringify([stepIndex, stepName, metric]);

/**
 * Condenses the successful samples of a check. A metric that fewer than a majority of the planned samples measured is
 * left out, so that it shows as a gap. `representative` is the index of the sample that is closest to all medians.
 */
export const summarizeSamples = (planned: number, samples: ReadonlyArray<ReadonlyArray<MetricValue>>) => {
  const byMetric = new Map<string, Array<MetricValue & { readonly sample: number }>>();
  samples.forEach((values, sample) =>
    values.forEach((value) => {
      const key = metricKey(value);
      byMetric.set(key, [...(byMetric.get(key) ?? []), { ...value, sample }]);
    }),
  );
  const distances = samples.map(() => 0);
  const metrics: MetricSummary[] = [];
  for (const measured of byMetric.values()) {
    if (measured.length < majorityOf(planned)) continue;
    const values = measured.map(({ value }) => value);
    const [middle, min, max] = [median(values), Math.min(...values), Math.max(...values)];
    const [{ stepIndex, stepName, stepType, metric }] = measured;
    metrics.push({ stepIndex, stepName, stepType, metric, median: middle, min, max, sampleCount: values.length });
    // Dividing by the spread gives milliseconds, scores and layout shifts the same weight.
    if (max > min)
      for (const { sample, value } of measured) distances[sample] += Math.abs(value - middle) / (max - min);
  }
  return { metrics, representative: distances.indexOf(Math.min(...distances)) };
};
