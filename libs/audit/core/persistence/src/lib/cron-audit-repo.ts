import { Context, type Effect } from 'effect';

import type {
  CronAuditRecord,
  CronCheckOutcome,
  CronCheckWithMetrics,
  CronCheckWithSamples,
  CronPauseReason,
  NewCronAudit,
} from './cron-audit-record';
import type { CronSettings } from '@app-speed/audit/core/domain';
import type { QueryError } from './db';

/** Stores Cron Audits. Deleted ones are never returned. */
export class CronAuditRepo extends Context.Service<
  CronAuditRepo,
  {
    readonly list: (projectId: string) => Effect.Effect<ReadonlyArray<CronAuditRecord>, QueryError>;
    readonly get: (id: string) => Effect.Effect<CronAuditRecord | null, QueryError>;
    /** The first check is due immediately. Returns `null` when the project has `activeLimit` active ones already. */
    readonly create: (input: NewCronAudit, activeLimit: number) => Effect.Effect<string | null, QueryError>;
    /** Changes the settings and the journey. A check that is running keeps the ones it started with. */
    readonly update: (
      id: string,
      changes: { readonly settings?: CronSettings; readonly templateId?: string },
    ) => Effect.Effect<void, QueryError>;
    /** Also cancels the check that is running. Its current sample finishes. */
    readonly pause: (id: string, reason: CronPauseReason) => Effect.Effect<void, QueryError>;
    /** Starts over: no failures, and a check that is due immediately. Returns `false` when the limit is reached. */
    readonly resume: (id: string, activeLimit: number) => Effect.Effect<boolean, QueryError>;
    /** Stops it for good. Its checks and runs are kept. */
    readonly remove: (id: string) => Effect.Effect<void, QueryError>;

    /** Checks, newest first. */
    readonly listChecks: (
      id: string,
      page: { readonly limit: number; readonly before: Date | null },
    ) => Effect.Effect<ReadonlyArray<CronCheckWithSamples>, QueryError>;
    /**
     * Completed checks with their values in chronological order: those since `since`, and always the newest
     * `atLeast` successful ones.
     */
    readonly listMetrics: (
      id: string,
      range: { readonly since: Date | null; readonly atLeast: number },
    ) => Effect.Effect<ReadonlyArray<CronCheckWithMetrics>, QueryError>;

    readonly listDue: () => Effect.Effect<ReadonlyArray<CronAuditRecord>, QueryError>;
    /**
     * Starts the check that is due and queues its first sample. Does neither when another dispatcher was faster, or
     * when the previous check is still running, in which case this slot is skipped.
     */
    readonly startDueCheck: (id: string) => Effect.Effect<boolean, QueryError>;
    readonly listRunningChecks: () => Effect.Effect<
      ReadonlyArray<{ readonly cronAudit: CronAuditRecord; readonly check: CronCheckWithSamples }>,
      QueryError
    >;
    /** Queues a sample once, and only while the check is running. */
    readonly queueSample: (checkId: string, sampleNumber: number) => Effect.Effect<boolean, QueryError>;
    /** Completes a running check once, and pauses the Cron Audit after too many failures. */
    readonly completeCheck: (checkId: string, outcome: CronCheckOutcome) => Effect.Effect<boolean, QueryError>;
  }
>()('CronAuditRepo') {}
