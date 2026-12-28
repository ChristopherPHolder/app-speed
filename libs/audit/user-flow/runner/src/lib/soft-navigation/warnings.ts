import type { TraceEvent } from 'lighthouse';

export const TIMESPAN_SOFT_NAVIGATION_WARNING =
  'A soft navigation was detected during this timespan. ' +
  'Use a navigation step to capture FCP and LCP alongside INP.';
export const MULTIPLE_NAVIGATION_WARNING =
  'Multiple navigations were detected in this navigation step. Results may combine different page views. ' +
  'Record each navigation in a separate step.';

export function documentNavigationCount(events: TraceEvent[], frameId: string): number {
  return events.filter(
    (event) =>
      event.name === 'navigationStart' &&
      event.args['frame'] === frameId &&
      event.args['data']?.isLoadingMainFrame === true &&
      typeof event.args['data']?.documentLoaderURL === 'string' &&
      /^(chrome|https?):/.test(event.args['data'].documentLoaderURL),
  ).length;
}
