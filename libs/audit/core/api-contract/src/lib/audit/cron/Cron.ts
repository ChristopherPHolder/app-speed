import { Schema } from 'effect';

import { AuditKindSchema, CronMetricSchema, CronSettingsSchema, DeviceSchema } from '@app-speed/audit/core/domain';

import { AuditId, AuditResultStatusSchema, AuditRunStatusSchema } from '../Audit';

const Count = Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
export const CronAuditId = Schema.NonEmptyString;

const CheckStatus = Schema.Literals(['RUNNING', 'SUCCESS', 'FAILURE', 'CANCELLED']).annotate({
  description: 'CANCELLED checks were interrupted by pausing. They do not count as failures.',
});

export const CronStepSchema = Schema.Struct({
  stepIndex: Count,
  stepName: Schema.String,
  /** How Lighthouse measured it: `navigation`, `timespan` or `snapshot`. */
  stepType: Schema.String,
});

const CronChangeSchema = Schema.Struct({
  ...CronStepSchema.fields,
  metric: CronMetricSchema,
  direction: Schema.Literals(['UP', 'DOWN']).annotate({
    description:
      'The last two checks are both above (UP) or below (DOWN) the usual range. For scores UP is better, for times ' +
      'and CLS it is worse.',
  }),
});

const CheckRunSchema = Schema.Struct({
  auditId: AuditId,
  status: AuditRunStatusSchema,
  resultStatus: Schema.NullOr(AuditResultStatusSchema),
  errorMessage: Schema.NullOr(Schema.String),
});

export const CronCheckSchema = Schema.Struct({
  checkId: Schema.String,
  dueAt: Schema.String,
  completedAt: Schema.NullOr(Schema.String),
  status: CheckStatus,
  plannedRuns: Count,
  /** Fewer than planned when the check ended early because a majority could no longer succeed. */
  runs: Schema.Array(CheckRunSchema),
  representativeAuditId: Schema.NullOr(AuditId).annotate({
    description: 'The run that is closest to the medians. Open its report to see what is behind the values.',
  }),
});

export const CronAuditSchema = Schema.Struct({
  cronAuditId: CronAuditId,
  title: Schema.String,
  kind: AuditKindSchema,
  ...CronSettingsSchema.fields,
  status: Schema.Literals(['ACTIVE', 'PAUSED']),
  pauseReason: Schema.NullOr(Schema.Literals(['USER', 'FAILURES', 'PROJECT_DELETED'])).annotate({
    description: 'FAILURES means that it paused itself after too many failed checks in a row.',
  }),
  consecutiveFailures: Count,
  nextCheckAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  lastCheck: Schema.NullOr(CronCheckSchema),
  changes: Schema.Array(CronChangeSchema),
  canManage: Schema.Boolean.annotate({
    description: 'Whether this account may change, pause and delete it: its creator and workspace admins can.',
  }),
});

export const CronAuditDetailSchema = Schema.Struct({
  ...CronAuditSchema.fields,
  device: Schema.NullOr(DeviceSchema),
  /** Empty until a check has succeeded. */
  steps: Schema.Array(CronStepSchema),
});

const CheckValueSchema = Schema.Struct({
  median: Schema.Finite,
  min: Schema.Finite,
  max: Schema.Finite,
  sampleCount: Count,
});

const CronSeriesPointSchema = Schema.Struct({
  checkId: Schema.String,
  dueAt: Schema.String,
  status: Schema.Literals(['SUCCESS', 'FAILURE']),
  representativeAuditId: Schema.NullOr(AuditId),
  lighthouseVersion: Schema.NullOr(Schema.String),
  chromeVersion: Schema.NullOr(Schema.String),
  /** Changes when the journey was replaced. */
  journeyId: Schema.String,
  /** A metric that is missing was not measured. It is not zero. */
  values: Schema.Record(Schema.String, CheckValueSchema),
});

const CronTrendSchema = Schema.Struct({
  metric: CronMetricSchema,
  label: Schema.String,
  unit: Schema.Literals(['score', 'ms', 'unitless']),
  usualRange: Schema.NullOr(Schema.Struct({ low: Schema.Finite, high: Schema.Finite })).annotate({
    description: 'null until there are ten earlier checks with the same journey and browser to learn it from.',
  }),
  change: Schema.NullOr(Schema.Literals(['UP', 'DOWN'])),
  earlierChecks: Count,
});

export const CronSeriesSchema = Schema.Struct({
  step: CronStepSchema,
  points: Schema.Array(CronSeriesPointSchema),
  trends: Schema.Array(CronTrendSchema),
});

export const CronChecksPageSchema = Schema.Struct({
  items: Schema.Array(CronCheckSchema),
  nextCursor: Schema.NullOr(Schema.String),
});

export const CRON_SERIES_DAYS = [7, 30, 90] as const;
export const CreateCronAuditSchema = Schema.Struct({ auditId: AuditId, ...CronSettingsSchema.fields });
export const UpdateCronAuditSchema = Schema.Struct({
  /** A successful audit whose journey replaces the current one. */
  auditId: Schema.optional(AuditId),
  settings: Schema.optional(CronSettingsSchema),
});

export class CronAuditNotFound extends Schema.TaggedError<CronAuditNotFound>()(
  'CronAuditNotFound',
  { message: Schema.String },
  { httpApiStatus: 404 },
) {}

/** The request is understood but cannot be fulfilled. Its message is meant for the person who made it. */
export class CronAuditRejected extends Schema.TaggedError<CronAuditRejected>()(
  'CronAuditRejected',
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}

export class CronAuditUnavailable extends Schema.TaggedError<CronAuditUnavailable>()(
  'CronAuditUnavailable',
  { message: Schema.String },
  { httpApiStatus: 503 },
) {}
