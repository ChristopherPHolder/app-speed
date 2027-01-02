import { Effect, Option, Schema } from 'effect';

import { cronMetrics, type CronMetric, type MetricValue, type RunMetrics } from '@app-speed/audit/core/domain';

import type { MeasurementResult } from './measurement';
import { summarizeFlowResult } from './summary';

const MeasuringTools = Schema.Struct({
  steps: Schema.Array(
    Schema.Struct({
      lhr: Schema.Struct({
        lighthouseVersion: Schema.optional(Schema.String),
        environment: Schema.optional(Schema.Struct({ hostUserAgent: Schema.optional(Schema.String) })),
      }),
    }),
  ),
});
const decodeTools = Schema.decodeUnknownOption(MeasuringTools);

const chartedMetrics = new Map<string, CronMetric>(cronMetrics.map((metric) => [metric, metric]));

/** The values of an audit that can be compared with another run of it. Chrome traces have none. */
export const stepMetrics = Effect.fn('stepMetrics')(function* (results: ReadonlyArray<MeasurementResult>) {
  const lighthouse = results.find((result) => result.type === 'lighthouse');
  if (!lighthouse) return { values: [], lighthouseVersion: null, chromeVersion: null } satisfies RunMetrics;

  const { steps } = yield* summarizeFlowResult(lighthouse.flowResult);
  const values = steps.flatMap((step, stepIndex): MetricValue[] => {
    const stepType = step.gatherMode ?? 'navigation';
    const measured = [
      // Lighthouse scores a snapshot by the share of passed audits, which says nothing about speed.
      ...Object.entries(step.scores).filter(([category]) => category !== 'performance' || stepType !== 'snapshot'),
      ...step.metrics.map(({ id, value }) => [id, value] as const),
    ];
    return measured.flatMap(([id, value]) => {
      const metric = chartedMetrics.get(id);
      return metric === undefined || value === null
        ? []
        : [{ stepIndex, stepName: step.name, stepType, metric, value }];
    });
  });
  const tools = Option.getOrUndefined(decodeTools(lighthouse.flowResult))?.steps[0]?.lhr;
  return {
    values,
    lighthouseVersion: tools?.lighthouseVersion ?? null,
    chromeVersion: tools?.environment?.hostUserAgent?.match(/Chrome\/([\d.]+)/)?.[1] ?? null,
  } satisfies RunMetrics;
});
