import { Match, Schema } from 'effect';

import type { UserFlowAuditDefinition } from '../audit.schema';
import { UserflowStepSchema } from '../lighthouse-userflow/lighthouse-userflow-step';

/** What an audit can record along its journey. The type of a result selects how it is stored and shown. */
export const MeasurementTypeSchema = Schema.Literals(['lighthouse']);
export type MeasurementType = typeof MeasurementTypeSchema.Type;

/** All Lighthouse steps in an audit form one result. `flowResult` is a Lighthouse `FlowResult`. */
const LighthouseResultSchema = Schema.Struct({
  type: MeasurementTypeSchema.pick(['lighthouse']),
  flowResult: Schema.Unknown,
});

export const MeasurementResultSchema = Schema.Union([LighthouseResultSchema]);
export type MeasurementResult = typeof MeasurementResultSchema.Type;

/** A result of a successful audit, including the files that are served separately. */
export const CompletedMeasurementSchema = Schema.Union([
  Schema.Struct({ ...LighthouseResultSchema.fields, reportHtml: Schema.String }),
]);
export type CompletedMeasurement = typeof CompletedMeasurementSchema.Type;

export const CompletedMeasurementsSchema = Schema.NonEmptyArray(CompletedMeasurementSchema);
export type CompletedMeasurements = typeof CompletedMeasurementsSchema.Type;

/** Leaves out the files, which are large and served separately. */
export const withoutFiles: (result: CompletedMeasurement) => MeasurementResult =
  Match.type<CompletedMeasurement>().pipe(
    Match.discriminatorsExhaustive('type')({ lighthouse: ({ type, flowResult }) => ({ type, flowResult }) }),
  );

const isLighthouseStep = Schema.is(UserflowStepSchema);

/** The measurement types of a journey, ordered by their first step. */
export const measurementTypes = (steps: UserFlowAuditDefinition['steps']): ReadonlyArray<MeasurementType> => [
  ...new Set(steps.flatMap((step): MeasurementType[] => (isLighthouseStep(step) ? ['lighthouse'] : []))),
];
