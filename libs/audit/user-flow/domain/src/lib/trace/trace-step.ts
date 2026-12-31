import { Schema, SchemaTransformation } from 'effect';
import {
  AuditCustomStepBaseSchema,
  type BuilderStepVariantDefinition,
  PUPPETEER_REPLAY_CUSTOM_STEP_TYPE,
} from '@app-speed/audit/core/domain';

export const TRACE_STEP_TYPE = {
  START_TRACE: 'startTrace',
  STOP_TRACE: 'stopTrace',
} as const;

const { CUSTOM_STEP } = PUPPETEER_REPLAY_CUSTOM_STEP_TYPE;

export const StartTraceStepSchema = Schema.Struct({
  ...AuditCustomStepBaseSchema.fields,
  step: Schema.Literal(TRACE_STEP_TYPE.START_TRACE),
  name: Schema.optional(Schema.NonEmptyString),
});

export const StopTraceStepSchema = Schema.Struct({
  ...AuditCustomStepBaseSchema.fields,
  step: Schema.Literal(TRACE_STEP_TYPE.STOP_TRACE),
});

/** `startTrace` and `stopTrace` delimit what one Chrome performance trace records. */
export const TraceStepSchema = Schema.Union([StartTraceStepSchema, StopTraceStepSchema]);

const StartTraceRunnerStepSchema = StartTraceStepSchema.pipe(
  Schema.decodeTo(
    Schema.Struct({
      type: Schema.Literal(CUSTOM_STEP),
      name: Schema.Literal(TRACE_STEP_TYPE.START_TRACE),
      parameters: Schema.optional(Schema.Struct({ name: Schema.String })),
    }),
    SchemaTransformation.transform({
      decode: ({ name }) => ({
        type: CUSTOM_STEP,
        name: TRACE_STEP_TYPE.START_TRACE,
        ...(name ? { parameters: { name } } : {}),
      }),
      encode: ({ parameters }) => ({
        type: CUSTOM_STEP,
        step: TRACE_STEP_TYPE.START_TRACE,
        name: parameters?.name,
      }),
    }),
  ),
);

const StopTraceRunnerStepSchema = StopTraceStepSchema.pipe(
  Schema.decodeTo(
    Schema.Struct({
      type: Schema.Literal(CUSTOM_STEP),
      name: Schema.Literal(TRACE_STEP_TYPE.STOP_TRACE),
      parameters: Schema.optional(Schema.Undefined),
    }),
    SchemaTransformation.transform({
      decode: () => ({ type: CUSTOM_STEP, name: TRACE_STEP_TYPE.STOP_TRACE }),
      encode: () => ({ type: CUSTOM_STEP, step: TRACE_STEP_TYPE.STOP_TRACE }),
    }),
  ),
);

export const TraceRunnerStepSchema = Schema.Union([StartTraceRunnerStepSchema, StopTraceRunnerStepSchema]);

/** The steps Puppeteer Replay hands to the runner. */
export const ReplayTraceStepSchema = Schema.Union([
  Schema.toType(StartTraceRunnerStepSchema),
  Schema.toType(StopTraceRunnerStepSchema),
]);

export const TraceBuilderStepVariants: readonly BuilderStepVariantDefinition[] = [
  {
    id: TRACE_STEP_TYPE.START_TRACE,
    schema: StartTraceStepSchema,
    defaultValue: { type: CUSTOM_STEP, step: TRACE_STEP_TYPE.START_TRACE },
  },
  {
    id: TRACE_STEP_TYPE.STOP_TRACE,
    schema: StopTraceStepSchema,
    defaultValue: { type: CUSTOM_STEP, step: TRACE_STEP_TYPE.STOP_TRACE },
  },
];
