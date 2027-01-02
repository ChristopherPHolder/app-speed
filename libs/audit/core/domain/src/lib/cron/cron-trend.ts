import { CRON_METRICS, median, type CronMetric } from './cron-metrics';

/** How many earlier checks are needed before the usual range means anything, and how many it considers. */
export const USUAL_RANGE_CHECKS = { minimum: 10, maximum: 20 } as const;
/** A value has changed once this many checks in a row are outside the usual range. */
const CONFIRMING_CHECKS = 2;
/** The number of successful checks that `metricTrend` can use. */
export const TREND_CHECKS = USUAL_RANGE_CHECKS.maximum + CONFIRMING_CHECKS;

/** Differences below these do not matter to a person, however steady the values were before. */
const MINIMUM_DIFFERENCE = { score: 3, ms: 50, unitless: 0.02 } as const;
const RELATIVE_DIFFERENCE = 0.05;
/** Makes the median absolute deviation comparable to a standard deviation for normally distributed values. */
const MAD_TO_DEVIATION = 1.4826;

export interface UsualRange {
  readonly low: number;
  readonly high: number;
}
export type MetricChange = 'UP' | 'DOWN';

export interface TrendPoint {
  /** `null` when the check did not measure the metric. */
  readonly value: number | null;
  /** Values are only comparable when this is equal: the same journey, measured by the same tools. */
  readonly baseline: string;
}

export const usualRange = (metric: CronMetric, earlier: ReadonlyArray<number>): UsualRange | null => {
  if (earlier.length < USUAL_RANGE_CHECKS.minimum) return null;
  const values = earlier.slice(-USUAL_RANGE_CHECKS.maximum);
  const center = median(values);
  const deviation = MAD_TO_DEVIATION * median(values.map((value) => Math.abs(value - center)));
  const { unit } = CRON_METRICS[metric];
  const tolerance = Math.max(3 * deviation, RELATIVE_DIFFERENCE * center, MINIMUM_DIFFERENCE[unit]);
  return {
    low: Math.max(0, center - tolerance),
    high: unit === 'score' ? Math.min(100, center + tolerance) : center + tolerance,
  };
};

/**
 * Compares the last two checks with the usual range of the ones before. A single check outside the range is usually
 * noise. `points` are chronological.
 */
export const metricTrend = (metric: CronMetric, points: ReadonlyArray<TrendPoint>) => {
  const measured = points.flatMap(({ value, baseline }) => (value === null ? [] : [{ value, baseline }]));
  const baseline = measured.at(-1)?.baseline;
  const values = measured.filter((point) => point.baseline === baseline).map(({ value }) => value);
  const earlier = values.slice(0, -CONFIRMING_CHECKS);
  const latest = values.slice(-CONFIRMING_CHECKS);
  const range = usualRange(metric, earlier);
  const change: MetricChange | null =
    range === null
      ? null
      : latest.every((value) => value > range.high)
        ? 'UP'
        : latest.every((value) => value < range.low)
          ? 'DOWN'
          : null;
  return { range, change, earlierChecks: earlier.length };
};
