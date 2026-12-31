import { styleText } from 'node:util';
import { Effect, FileSystem, Path } from 'effect';
import { AuditFileError, AuditFiles } from '@app-speed/audit/core/runner';
import type {
  CompletedMeasurement,
  MeasurementResult,
  UserFlowAuditDefinition,
  UserFlowResultSummary,
} from '@app-speed/audit/user-flow/domain';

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

const formatDuration = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const formatSize = (bytes: number) =>
  bytes < 1_000_000 ? `${Math.ceil(bytes / 1000)} kB` : `${(bytes / 1_000_000).toFixed(1)} MB`;

export const formatSummary = ({ steps, traces }: UserFlowResultSummary) =>
  [
    ...steps.map((step) => {
      const scores = Object.entries(step.scores).flatMap(([id, score]) =>
        score === null ? [] : [`${categoryLabels[id] ?? id} ${styleScore(score)}`],
      );
      const metrics = step.metrics.flatMap(({ id, title, displayValue }) =>
        displayValue === null ? [] : [`${metricLabels[id] ?? title} ${displayValue}`],
      );
      return [styleText('bold', step.name), ...[scores, metrics].filter((row) => row.length > 0).map(formatRow)].join(
        '\n',
      );
    }),
    ...traces.map(({ name, durationMs, sizeBytes }) =>
      [styleText('bold', name), formatRow([`Trace of ${formatDuration(durationMs)}`, formatSize(sizeBytes)])].join(
        '\n',
      ),
    ),
  ].join('\n\n');

const formatRow = (values: ReadonlyArray<string>) => `  ${values.join(' · ')}`;

/** Where results go without `--output`. The same audit keeps the same folder, so an open report can be reloaded. */
export const defaultOutputDirectory = ({ title }: Pick<UserFlowAuditDefinition, 'title'>) => {
  const name = title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');
  return `app-speed-results/${name || 'audit'}`;
};

export type SavedFiles = {
  readonly result: string | null;
  readonly report: string | null;
  readonly traces: ReadonlyArray<string>;
};

const mapOutputError = <A, E, R>(effect: Effect.Effect<A, E, R>, directory: string) =>
  Effect.mapError(effect, () => new OutputNotWritable({ directory }));

/** Creates the output folder. Called before the audit, so a bad path fails at once and not minutes later. */
export const prepareOutputDirectory = Effect.fn('prepareOutputDirectory')(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(directory, { recursive: true });
  yield* fs.access(directory, { writable: true });
}, mapOutputError);

/** Copies traces to the output folder, where they are the reference in the result. */
export const localAuditFiles = Effect.fn('localAuditFiles')(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return AuditFiles.of({
    store: ({ name, path: source }) => {
      const target = path.join(directory, name);
      return fs.copyFile(source, target).pipe(
        Effect.mapError(
          (cause) => new AuditFileError({ message: `The trace cannot be saved in ${directory}.`, cause }),
        ),
        Effect.as(target),
      );
    },
  });
});

const TRACE_FILE = /^trace-\d+\.json\.gz$/;

/**
 * Saves the Lighthouse result and report beside the traces, which are already in the folder. Files of an earlier run
 * that this one did not produce are removed. An incomplete audit has no report.
 */
export const saveResults = Effect.fn('saveResults')(function* (
  directory: string,
  results: ReadonlyArray<MeasurementResult | CompletedMeasurement>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const lighthouse = results.find((result) => result.type === 'lighthouse');
  const save = Effect.fnUntraced(function* (name: string, content: string | null) {
    const file = path.join(directory, name);
    if (content === null) {
      yield* fs.remove(file, { force: true });
      return null;
    }
    yield* fs.writeFileString(file, content);
    return file;
  });

  const traces = results.flatMap((result) => (result.type === 'trace' ? [result.file] : []));
  const outdated = (yield* fs.readDirectory(directory)).filter(
    (name) => TRACE_FILE.test(name) && !traces.includes(path.join(directory, name)),
  );
  yield* Effect.forEach(outdated, (name) => save(name, null));
  return {
    result: yield* save('result.json', lighthouse ? JSON.stringify(lighthouse.flowResult) : null),
    report: yield* save('report.html', lighthouse && 'reportHtml' in lighthouse ? lighthouse.reportHtml : null),
    traces,
  } satisfies SavedFiles;
}, mapOutputError);
