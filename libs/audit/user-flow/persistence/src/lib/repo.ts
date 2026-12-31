import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { Clock, Context, Effect, Layer } from 'effect';

import {
  auditResultTable,
  auditRunTable,
  DbClient,
  QueryError,
  type AuditRunId,
  type AuditTemplateId,
  RecordPersistenceService,
} from '@app-speed/audit/core/persistence';
import type { CompletedMeasurements, UserFlowAuditDefinition } from '@app-speed/audit/user-flow/domain';

import { userFlowAuditResultTable, userFlowAuditTemplateTable } from './schema';
import { loadResults, prepareResults, toQueryError } from './stored-results';

export type UserFlowAuditResult =
  { status: 'SUCCESS'; results: CompletedMeasurements } | { status: 'FAILURE'; error: unknown };

export class UserFlowAuditRepo extends Context.Service<
  UserFlowAuditRepo,
  {
    getDefinition: (templateId: AuditTemplateId) => Effect.Effect<UserFlowAuditDefinition | null, QueryError>;
    getResultByRunId: (id: AuditRunId) => Effect.Effect<UserFlowAuditResult | null, QueryError>;
    completeSuccess: (
      id: AuditRunId,
      results: CompletedMeasurements,
      durationMs: number,
    ) => Effect.Effect<void, QueryError>;
  }
>()('UserFlowAuditRepo') {}

const getDefinition = Effect.fn('db.userFlow.getDefinition')(function* (templateId: AuditTemplateId) {
  const db = yield* DbClient;
  const row = yield* db.run(
    async (client) =>
      (
        await client
          .select({ definition: userFlowAuditTemplateTable.definition })
          .from(userFlowAuditTemplateTable)
          .where(eq(userFlowAuditTemplateTable.templateId, templateId))
          .limit(1)
      )[0],
  );
  return row?.definition ?? null;
});

const getResultByRunId = Effect.fn('db.userFlow.getResultByRunId')(function* (id: AuditRunId) {
  const db = yield* DbClient;
  const records = yield* RecordPersistenceService;
  const row = yield* db.run(
    async (client) =>
      (
        await client
          .select({
            status: auditResultTable.status,
            error: auditResultTable.error,
            flowResultRecordKey: userFlowAuditResultTable.flowResultRecordKey,
            reportHtmlRecordKey: userFlowAuditResultTable.reportHtmlRecordKey,
            results: userFlowAuditResultTable.results,
          })
          .from(auditResultTable)
          .leftJoin(userFlowAuditResultTable, eq(userFlowAuditResultTable.resultId, auditResultTable.id))
          .where(eq(auditResultTable.runId, id))
          .limit(1)
      )[0],
  );
  if (!row) return null;
  if (row.status === 'FAILURE') return { status: 'FAILURE' as const, error: row.error };

  const results = yield* loadResults(records, row);
  return { status: 'SUCCESS' as const, results };
});

const completeSuccess = Effect.fn('db.userFlow.completeSuccess')(function* (
  id: AuditRunId,
  results: CompletedMeasurements,
  durationMs: number,
) {
  const db = yield* DbClient;
  const records = yield* RecordPersistenceService;
  const now = new Date(yield* Clock.currentTimeMillis);
  const resultId = randomUUID();
  const { columns, contents } = yield* prepareResults(records, id, results);
  yield* Effect.forEach(contents, ({ key, value }) => records.put(key, value).pipe(Effect.catch(toQueryError)));

  yield* db.run((client) =>
    client.transaction(async (tx) => {
      await tx
        .update(auditRunTable)
        .set({
          status: 'COMPLETE',
          completedAt: now,
          durationMs: Math.round(durationMs),
          updatedAt: now,
        })
        .where(eq(auditRunTable.id, id));
      await tx.insert(auditResultTable).values({
        id: resultId,
        runId: id,
        status: 'SUCCESS',
        error: null,
        createdAt: now,
      });
      await tx.insert(userFlowAuditResultTable).values({ resultId, ...columns });
    }),
  );
});

export const UserFlowAuditRepoLive = Layer.effect(UserFlowAuditRepo)(
  Effect.gen(function* () {
    const db = yield* DbClient;
    const records = yield* RecordPersistenceService;
    const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(Effect.provideService(DbClient, db), Effect.provideService(RecordPersistenceService, records));
    return {
      getDefinition: (templateId: AuditTemplateId) => provide(getDefinition(templateId)),
      getResultByRunId: (id: AuditRunId) => provide(getResultByRunId(id)),
      completeSuccess: (id: AuditRunId, results: CompletedMeasurements, durationMs: number) =>
        provide(completeSuccess(id, results, durationMs)),
    };
  }),
);
