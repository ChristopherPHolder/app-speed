import { Match, Schema } from 'effect';

import { ThrottlingSchema } from '@app-speed/audit/core/domain';

/** An audit measures its journey with one of these. The type of a result selects how it is stored and shown. */
export const MeasurementTypeSchema = Schema.Literals(['lighthouse', 'trace']);
export type MeasurementType = typeof MeasurementTypeSchema.Type;

/** All Lighthouse steps in an audit form one result. `flowResult` is a Lighthouse `FlowResult`. */
const LighthouseResultSchema = Schema.Struct({
  type: MeasurementTypeSchema.pick(['lighthouse']),
  flowResult: Schema.Unknown,
});

/** One Chrome performance trace. The trace itself is a gzipped file that is stored and served separately. */
export const TraceResultSchema = Schema.Struct({
  type: MeasurementTypeSchema.pick(['trace']),
  name: Schema.String,
  /** Identifies the stored file within its audit. */
  file: Schema.NonEmptyString,
  /** Compressed size. */
  sizeBytes: Schema.Finite,
  durationMs: Schema.Finite,
  /** Chrome's trace buffer was full, so the end of the recording is missing. */
  incomplete: Schema.optional(Schema.Boolean),
  throttling: Schema.optional(ThrottlingSchema),
});
export type TraceResult = typeof TraceResultSchema.Type;

export const MeasurementResultSchema = Schema.Union([LighthouseResultSchema, TraceResultSchema]);
export type MeasurementResult = typeof MeasurementResultSchema.Type;

/** A result of a successful audit, including the files that are served separately. */
export const CompletedMeasurementSchema = Schema.Union([
  Schema.Struct({ ...LighthouseResultSchema.fields, reportHtml: Schema.String }),
  TraceResultSchema,
]);
export type CompletedMeasurement = typeof CompletedMeasurementSchema.Type;

export const CompletedMeasurementsSchema = Schema.NonEmptyArray(CompletedMeasurementSchema);
export type CompletedMeasurements = typeof CompletedMeasurementsSchema.Type;

/** Leaves out the files, which are large and served separately. */
export const withoutFiles: (result: CompletedMeasurement) => MeasurementResult =
  Match.type<CompletedMeasurement>().pipe(
    Match.discriminatorsExhaustive('type')({
      lighthouse: ({ type, flowResult }): MeasurementResult => ({ type, flowResult }),
      trace: (trace): MeasurementResult => trace,
    }),
  );
