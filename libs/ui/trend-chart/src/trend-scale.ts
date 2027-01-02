import type { TrendChartPoint } from './trend-chart.types';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Steps people read easily, in hours. */
const TIME_STEPS = [1, 3, 6, 12, 24, 48, 72, 96, 168, 336, 720];

/** Round numbers from zero to just above `highest`. */
export const valueTicks = (highest: number, count = 4): ReadonlyArray<number> => {
  if (!(highest > 0)) return [0, 1];
  const rough = highest / count;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 2.5, 5].find((factor) => factor * magnitude >= rough) ?? 10) * magnitude;
  // Multiplying and rounding instead of adding, because 0.1 + 0.2 is not 0.3.
  return Array.from({ length: Math.ceil(highest / step - 1e-9) + 1 }, (_, index) =>
    Number((index * step).toPrecision(12)),
  );
};

/** At most `count` moments between `from` and `to`, on full hours or at midnight in the local time zone. */
export const timeTicks = (from: number, to: number, count: number) => {
  const hours =
    TIME_STEPS.find((step) => (to - from) / (step * HOUR) <= count) ?? Math.ceil((to - from) / count / DAY) * 24;
  const showsTime = hours < 24;
  const tick = new Date(from);
  tick.setMinutes(0, 0, 0);
  if (showsTime) tick.setHours(Math.floor(tick.getHours() / hours) * hours);
  // The first midnight inside the range, so that a short range does not lose its first label.
  else if (tick.setHours(0) < from) tick.setDate(tick.getDate() + 1);
  const ticks: number[] = [];
  // Calendar fields and not milliseconds, so that midnight stays midnight when the clocks change.
  for (
    ;
    tick.getTime() <= to;
    showsTime ? tick.setHours(tick.getHours() + hours) : tick.setDate(tick.getDate() + hours / 24)
  )
    if (tick.getTime() >= from) ticks.push(tick.getTime());
  return { ticks, showsTime };
};

/** Splits the line at gaps, so that it never suggests values that were not measured. */
export const segments = (points: ReadonlyArray<TrendChartPoint>) => {
  const result: Array<Array<TrendChartPoint & { readonly value: number }>> = [[]];
  for (const point of points) {
    const { value } = point;
    if (value === null) result.push([]);
    else result.at(-1)?.push({ ...point, value });
  }
  return result.filter((segment) => segment.length > 0);
};

/** The index of the point closest to `at`. `points` are chronological and not empty. */
export const nearest = (points: ReadonlyArray<TrendChartPoint>, at: number) =>
  points.reduce((best, point, index) => (Math.abs(point.at - at) < Math.abs(points[best].at - at) ? index : best), 0);
