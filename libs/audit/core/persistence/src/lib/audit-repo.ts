import { Context, Effect, Schema } from 'effect';

import { QueryError } from './db';
import type { AuditResultRecord, AuditRunId, AuditRunRecord } from './audit-record';

export class AuditRepo extends Context.Service<
  AuditRepo,
  {
    claimNextRun: () => Effect.Effect<AuditRunRecord | null, QueryError | Schema.SchemaError>;
    hasScheduledRuns: () => Effect.Effect<boolean, QueryError>;
    getQueuePosition: (id: AuditRunId) => Effect.Effect<number | null, QueryError>;
    completeFailure: (id: AuditRunId, error: unknown, durationMs: number) => Effect.Effect<void, QueryError>;
    /** Fails runs that started before `startedBefore` and never finished. Returns the IDs of the runs it failed. */
    failAbandonedRuns: (startedBefore: Date, error: unknown) => Effect.Effect<ReadonlyArray<string>, QueryError>;
    getRunById: (id: AuditRunId) => Effect.Effect<AuditRunRecord | null, QueryError | Schema.SchemaError>;
    /**
     * Shares a run and returns the token of its share link. A run has one link at a time: sharing it again, also at the
     * same moment, returns the existing token. Returns `null` for an unknown run.
     */
    share: (id: AuditRunId) => Effect.Effect<string | null, QueryError>;
    /** Stops sharing a run. Its link never works again: sharing later creates another token. */
    unshare: (id: AuditRunId) => Effect.Effect<void, QueryError>;
    getResultByRunId: (id: AuditRunId) => Effect.Effect<AuditResultRecord | null, QueryError | Schema.SchemaError>;
  }
>()('AuditRepo') {}

export { AuditRunIdSchema } from './audit-record';
export type { AuditRunId } from './audit-record';
