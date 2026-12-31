import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { Clock, Effect, Layer } from 'effect';

import {
  sqliteAuditResultTable as auditResultTable,
  sqliteAuditRunTable as auditRunTable,
  SqliteDbClient,
  QueryError,
  type AuditRunId,
  type AuditTemplateId,
  RecordPersistenceService,
} from '@app-speed/audit/core/persistence';
import type { CompletedMeasurements } from '@app-speed/audit/user-flow/domain';

import { userFlowAuditResultTable, userFlowAuditTemplateTable } from './sqlite-schema';

import { UserFlowAuditRepo } from './repo';
import { loadResults, prepareResults } from './stored-results';

const getDefinition = Effect.fn('db.userFlow.getDefinition')(function* (templateId: AuditTemplateId) {
  const db = yield* SqliteDbClient;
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
  const db = yield* SqliteDbClient;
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
  const db = yield* SqliteDbClient;
  const records = yield* RecordPersistenceService;
  const now = new Date(yield* Clock.currentTimeMillis);
  const resultId = randomUUID();
  const { columns, contents } = yield* prepareResults(records, id, results);

  yield* db.run((client) =>
    client.transaction(async (tx) => {
      for (const { key, value } of contents) {
        await tx.run(sql`INSERT INTO records (key, value) VALUES (${key}, ${value})
          ON CONFLICT(key) DO UPDATE SET value=excluded.value`);
      }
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

export const SqliteUserFlowAuditRepoLive = Layer.effect(UserFlowAuditRepo)(
  Effect.gen(function* () {
    const db = yield* SqliteDbClient;
    const records = yield* RecordPersistenceService;
    const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(Effect.provideService(SqliteDbClient, db), Effect.provideService(RecordPersistenceService, records));
    return {
      getDefinition: (templateId: AuditTemplateId) => provide(getDefinition(templateId)),
      getResultByRunId: (id: AuditRunId) => provide(getResultByRunId(id)),
      completeSuccess: (id: AuditRunId, results: CompletedMeasurements, durationMs: number) =>
        provide(completeSuccess(id, results, durationMs)),
    };
  }),
);
