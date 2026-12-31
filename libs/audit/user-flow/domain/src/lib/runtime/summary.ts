import { Effect, Match, Predicate, Schema } from 'effect';

import type { MeasurementResult } from './measurement';

const categoryKeys = ['performance', 'accessibility', 'best-practices', 'seo'] as const;
const metricKeys = [
  'first-contentful-paint',
  'largest-contentful-paint',
  'total-blocking-time',
  'cumulative-layout-shift',
  'speed-index',
  'interactive',
  'interaction-to-next-paint',
] as const;

const Metric = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  value: Schema.NullOr(Schema.Finite),
  displayValue: Schema.NullOr(Schema.String),
  score: Schema.NullOr(Schema.Finite),
});
const timeSavingMetrics = ['LCP', 'FCP', 'TBT', 'INP'] as const;
const MetricSavings = Schema.Struct({
  LCP: Schema.optional(Schema.Finite),
  FCP: Schema.optional(Schema.Finite),
  TBT: Schema.optional(Schema.Finite),
  INP: Schema.optional(Schema.Finite),
  CLS: Schema.optional(Schema.Finite),
});
const Opportunity = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  displayValue: Schema.NullOr(Schema.String),
  score: Schema.NullOr(Schema.Finite),
  /** Largest estimated time saving across LCP, FCP, TBT and INP, in milliseconds. */
  savingsMs: Schema.NullOr(Schema.Finite),
  /** Estimated savings per metric as reported by Lighthouse (milliseconds, unitless for CLS). */
  metricSavings: MetricSavings,
});
const StepSummary = Schema.Struct({
  name: Schema.String,
  gatherMode: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  /** Category scores from 0 to 100. Categories that do not apply to the gather mode are null. */
  scores: Schema.Record(Schema.String, Schema.NullOr(Schema.Finite)),
  metrics: Schema.Array(Metric),
  opportunities: Schema.Array(Opportunity),
});
const TraceSummary = Schema.Struct({
  name: Schema.String,
  durationMs: Schema.Finite,
  /** Compressed size of the trace file. */
  sizeBytes: Schema.Finite,
});
export const UserFlowResultSummarySchema = Schema.Struct({
  steps: Schema.Array(StepSummary),
  /** Chrome performance traces. Open the result page to inspect or download them. */
  traces: Schema.Array(TraceSummary),
});
export type UserFlowResultSummary = typeof UserFlowResultSummarySchema.Type;

// The subset of a Lighthouse flow result the summary reads. Unknown fields are ignored; missing ones stay optional.
const LighthouseAudit = Schema.Struct({
  title: Schema.optional(Schema.String),
  score: Schema.optional(Schema.NullOr(Schema.Finite)),
  numericValue: Schema.optional(Schema.Finite),
  displayValue: Schema.optional(Schema.String),
  details: Schema.optional(
    Schema.Struct({ type: Schema.optional(Schema.String), overallSavingsMs: Schema.optional(Schema.Finite) }),
  ),
  metricSavings: Schema.optional(MetricSavings),
});
const LighthouseFlowResult = Schema.Struct({
  steps: Schema.Array(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      lhr: Schema.Struct({
        gatherMode: Schema.optional(Schema.String),
        finalDisplayedUrl: Schema.optional(Schema.String),
        finalUrl: Schema.optional(Schema.String),
        categories: Schema.optional(
          Schema.Record(
            Schema.String,
            Schema.Struct({
              score: Schema.optional(Schema.NullOr(Schema.Finite)),
              auditRefs: Schema.optional(
                Schema.Array(Schema.Struct({ id: Schema.String, group: Schema.optional(Schema.String) })),
              ),
            }),
          ),
        ),
        audits: Schema.optional(Schema.Record(Schema.String, LighthouseAudit)),
      }),
    }),
  ),
});
const decodeFlowResult = Schema.decodeUnknownEffect(LighthouseFlowResult);

/**
 * Condenses a Lighthouse flow result (several MB of JSON) to what a reader needs to reason about performance:
 * category scores, core metrics and the largest opportunities per step. The HTML report link has the rest.
 */
export const summarizeFlowResult = Effect.fn('summarizeFlowResult')(function* (flowResult: unknown) {
  const { steps } = yield* decodeFlowResult(flowResult);
  return {
    steps: steps.map((step, index) => {
      const audits = step.lhr.audits ?? {};
      const categories = step.lhr.categories ?? {};
      const scores = Object.fromEntries(
        categoryKeys.map((key) => {
          const score = categories[key]?.score;
          return [key, score === undefined || score === null ? null : Math.round(score * 100)];
        }),
      );
      const metrics = metricKeys.flatMap((id) => {
        const audit = audits[id];
        if (!audit) return [];
        return [
          {
            id,
            title: audit.title ?? id,
            value: audit.numericValue ?? null,
            displayValue: audit.displayValue ?? null,
            score: audit.score ?? null,
          },
        ];
      });
      // Lighthouse 13 reports recommendations as insight and diagnostic audits scored by metric savings; older
      // results use `opportunity` details instead.
      const recommended = new Set(
        (categories['performance']?.auditRefs ?? [])
          .filter((ref) => ref.group === 'insights' || ref.group === 'diagnostics')
          .map((ref) => ref.id),
      );
      const opportunities = Object.entries(audits)
        .filter(
          ([id, audit]) =>
            (recommended.has(id) || audit.details?.type === 'opportunity') &&
            Predicate.isNumber(audit.score) &&
            audit.score < 0.9,
        )
        .map(([id, audit]) => {
          const timeSavings = timeSavingMetrics.flatMap((metric) => audit.metricSavings?.[metric] ?? []);
          return {
            id,
            title: audit.title ?? id,
            displayValue: audit.displayValue ?? null,
            score: audit.score ?? null,
            savingsMs: audit.details?.overallSavingsMs ?? (timeSavings.length > 0 ? Math.max(...timeSavings) : null),
            metricSavings: audit.metricSavings ?? {},
          };
        })
        .sort((a, b) => (b.savingsMs ?? 0) - (a.savingsMs ?? 0) || (a.score ?? 1) - (b.score ?? 1))
        .slice(0, 5);
      return {
        name: step.name ?? `Step ${index + 1}`,
        gatherMode: step.lhr.gatherMode ?? null,
        url: step.lhr.finalDisplayedUrl ?? step.lhr.finalUrl ?? null,
        scores,
        metrics,
        opportunities,
      } satisfies UserFlowResultSummary['steps'][number];
    }),
  } satisfies Pick<UserFlowResultSummary, 'steps'>;
});

/** Summarizes the measured steps of all results, in order. */
export const summarizeResults = Effect.fn('summarizeResults')(function* (results: ReadonlyArray<MeasurementResult>) {
  const summaries = yield* Effect.forEach(results, (result) =>
    Match.value(result).pipe(
      Match.discriminatorsExhaustive('type')({
        lighthouse: ({ flowResult }) =>
          summarizeFlowResult(flowResult).pipe(Effect.map(({ steps }) => ({ steps, traces: [] }))),
        trace: ({ name, durationMs, sizeBytes }) =>
          Effect.succeed({ steps: [], traces: [{ name, durationMs, sizeBytes }] }),
      }),
    ),
  );
  return {
    steps: summaries.flatMap(({ steps }) => steps),
    traces: summaries.flatMap(({ traces }) => traces),
  } satisfies UserFlowResultSummary;
});
