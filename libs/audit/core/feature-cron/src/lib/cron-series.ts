import type { TrendChartMarker, TrendChartPoint } from '@app-speed/ui/trend-chart';

import type { CronSeriesPoint, CronTrend } from './api/cron-audit-api.service';

export const chartPoints = (
  points: ReadonlyArray<CronSeriesPoint>,
  metric: CronTrend['metric'],
): ReadonlyArray<TrendChartPoint> =>
  points.map(({ checkId, dueAt, status, values }) => {
    const value: CronSeriesPoint['values'][string] | undefined = values[metric];
    return {
      id: checkId,
      at: Date.parse(dueAt),
      value: value?.median ?? null,
      ...(value ? { low: value.min, high: value.max } : {}),
      failed: status === 'FAILURE',
    };
  });

const major = (version: string) => version.split('.')[0];
const withoutPatch = (version: string) => version.split('.').slice(0, 2).join('.');

/** Where values may differ for another reason than the page: a new version of a tool, or another journey. */
export const chartMarkers = (points: ReadonlyArray<CronSeriesPoint>): ReadonlyArray<TrendChartMarker> => {
  const succeeded = points.filter(({ status }) => status === 'SUCCESS');
  return succeeded.slice(1).flatMap((point, index) => {
    const previous = succeeded[index];
    const causes: string[] = [];
    if (point.journeyId !== previous.journeyId) causes.push('New journey');
    if (point.lighthouseVersion && point.lighthouseVersion !== previous.lighthouseVersion)
      causes.push(`Lighthouse ${withoutPatch(point.lighthouseVersion)}`);
    if (point.chromeVersion && major(point.chromeVersion) !== major(previous.chromeVersion ?? ''))
      causes.push(`Chrome ${major(point.chromeVersion)}`);
    if (causes.length === 0) return [];
    // Between the two checks, so that it does not cover either of them.
    return [{ at: (Date.parse(previous.dueAt) + Date.parse(point.dueAt)) / 2, label: causes.join(', ') }];
  });
};
