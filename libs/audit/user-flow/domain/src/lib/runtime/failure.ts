import { Schema } from 'effect';
import { ReplayDiagnosticsSchema } from '@app-speed/audit/core/domain';

import { MeasurementResultSchema, type MeasurementResult } from './measurement';

/** Persisted with the failed run; optional fields keep historical failures readable. */
export const UserFlowFailureSchema = Schema.Struct({
  name: Schema.String,
  message: Schema.String,
  diagnostics: Schema.optional(ReplayDiagnosticsSchema),
  /** Results of the measurements that finished before the failure. */
  partialResults: Schema.optional(Schema.Array(MeasurementResultSchema)),
  /** The Lighthouse `FlowResult` in failures stored before results were typed. Read it with `getPartialResults`. */
  partialResult: Schema.optional(Schema.Unknown),
});

export const getPartialResults = ({
  partialResults,
  partialResult,
}: typeof UserFlowFailureSchema.Type): ReadonlyArray<MeasurementResult> =>
  partialResults ?? (partialResult ? [{ type: 'lighthouse', flowResult: partialResult }] : []);
