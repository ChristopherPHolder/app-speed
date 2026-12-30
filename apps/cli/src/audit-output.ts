import { styleText } from 'node:util';
import { Effect, FileSystem, Path } from 'effect';
import type { UserFlowAuditDefinition, UserFlowResultSummary } from '@app-speed/audit/user-flow/domain';

import { OutputNotWritable } from './errors';

const categoryLabels: Record<string, string> = {
  performance: 'Performance',
  accessibility: 'Accessibility',
  'best-practices': 'Best practices',
  seo: 'SEO',
};
const metricLabels: Record<string, string> = {
  'first-contentful-paint': 'FCP',
  'largest-contentful-paint': 'LCP',
  'total-blocking-time': 'TBT',
  'cumulative-layout-shift': 'CLS',
  'speed-index': 'Speed Index',
  interactive: 'TTI',
  'interaction-to-next-paint': 'INP',
};

// Lighthouse's own thresholds. `styleText` drops the colour when stdout is not a terminal or NO_COLOR is set.
const styleScore = (score: number) => styleText(score >= 90 ? 'green' : score >= 50 ? 'yellow' : 'red', String(score));

export const formatSummary = ({ steps }: UserFlowResultSummary) =>
  steps
    .map((step) => {
      const scores = Object.entries(step.scores).flatMap(([id, score]) =>
        score === null ? [] : [`${categoryLabels[id] ?? id} ${styleScore(score)}`],
      );
      const metrics = step.metrics.flatMap(({ id, title, displayValue }) =>
        displayValue === null ? [] : [`${metricLabels[id] ?? title} ${displayValue}`],
      );
      return [styleText('bold', step.name), ...[scores, metrics].filter((row) => row.length > 0).map(formatRow)].join(
        '\n',
      );
    })
    .join('\n\n');

const formatRow = (values: ReadonlyArray<string>) => `  ${values.join(' · ')}`;

/** Where results go without `--output`. The same audit keeps the same folder, so an open report can be reloaded. */
export const defaultOutputDirectory = ({ title }: Pick<UserFlowAuditDefinition, 'title'>) => {
  const name = title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');
  return `app-speed-results/${name || 'audit'}`;
};

export type SavedFiles = { readonly result: string; readonly report: string | null };

const mapOutputError = <A, E, R>(effect: Effect.Effect<A, E, R>, directory: string) =>
  Effect.mapError(effect, () => new OutputNotWritable({ directory }));

/** Creates the output folder. Called before the audit, so a bad path fails at once and not minutes later. */
export const prepareOutputDirectory = Effect.fn('prepareOutputDirectory')(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(directory, { recursive: true });
  yield* fs.access(directory, { writable: true });
}, mapOutputError);

/** Saves the Lighthouse result and report. An incomplete audit has no report, so one from an earlier run is removed. */
export const saveResult = Effect.fn('saveResult')(function* (
  directory: string,
  { flowResult, reportHtml }: { readonly flowResult: unknown; readonly reportHtml: string | null },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const result = path.join(directory, 'result.json');
  const report = path.join(directory, 'report.html');
  yield* fs.writeFileString(result, JSON.stringify(flowResult));
  if (reportHtml === null) {
    yield* fs.remove(report, { force: true });
    return { result, report: null } satisfies SavedFiles;
  }
  yield* fs.writeFileString(report, reportHtml);
  return { result, report } satisfies SavedFiles;
}, mapOutputError);
