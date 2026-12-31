import { Schema } from 'effect';
import { ReplayDiagnosticsSchema } from '@app-speed/audit/core/domain';

// Keep the same brand label as persistence to stay type-compatible across layers.
export const AuditId = Schema.NonEmptyString.pipe(Schema.brand('AuditRunId'));

export type AuditIdType = typeof AuditId.Type;
export const AuditRunStatusSchema = Schema.Literals(['SCHEDULED', 'IN_PROGRESS', 'COMPLETE']);
export const AuditResultStatusSchema = Schema.Literals(['SUCCESS', 'FAILURE']);

export const AuditErrorSchema = Schema.Struct({
  name: Schema.String,
  message: Schema.String,
  stack: Schema.String,
  diagnostics: Schema.optional(ReplayDiagnosticsSchema),
  /** Typed results of the measurements that finished before the failure. */
  partialResults: Schema.optional(Schema.Array(Schema.Unknown)),
  /** Replaced by `partialResults`. Runners that have not been updated still send it. */
  partialResult: Schema.optional(Schema.Unknown),
});

export class AuditNotFoundError extends Schema.TaggedError<AuditNotFoundError>()(
  'AuditNotFoundError',
  { id: AuditId },
  { httpApiStatus: 404 },
) {}

const ApiErrorDetailsSchema = Schema.optional(Schema.Record(Schema.String, Schema.Unknown));

export class AuditHistoryInvalidQueryError extends Schema.TaggedError<AuditHistoryInvalidQueryError>()(
  'AuditHistoryInvalidQueryError',
  {
    code: Schema.Literal('INVALID_QUERY'),
    message: Schema.String,
    details: ApiErrorDetailsSchema,
  },
  { httpApiStatus: 400 },
) {}

export class AuditHistoryInvalidCursorError extends Schema.TaggedError<AuditHistoryInvalidCursorError>()(
  'AuditHistoryInvalidCursorError',
  {
    code: Schema.Literal('INVALID_CURSOR'),
    message: Schema.String,
    details: ApiErrorDetailsSchema,
  },
  { httpApiStatus: 400 },
) {}

export class AuditHistoryInternalError extends Schema.TaggedError<AuditHistoryInternalError>()(
  'AuditHistoryInternalError',
  {
    code: Schema.Literal('INTERNAL_ERROR'),
    message: Schema.String,
    details: ApiErrorDetailsSchema,
  },
  { httpApiStatus: 500 },
) {}
