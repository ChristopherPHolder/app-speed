import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { Clock, Effect, Layer, Match, Option, Schema } from 'effect';

import {
  sqliteAuditResultTable as auditResultTable,
  sqliteAuditRunTable as auditRunTable,
  SqliteDbClient,
  QueryError,
  type AuditRunId,
  type AuditTemplateId,
  type RecordPersistence,
  RecordPersistenceError,
  RecordPersistenceService,
} from '@app-speed/audit/core/persistence';
import type { CompletedMeasurements } from '@app-speed/audit/user-flow/domain';

import { userFlowAuditResultTable, userFlowAuditTemplateTable } from './sqlite-schema';

import { UserFlowAuditRepo } from './repo';

const toQueryError = (error: RecordPersistenceError) =>
  new QueryError({ message: `Record persistence ${error.operation} failed: ${error.message}`, cause: error });

const JsonRecordSchema = Schema.fromJsonString(Schema.Unknown);
const encodeJsonRecord = Schema.encodeUnknownEffect(JsonRecordSchema);
const decodeJsonRecord = Schema.decodeUnknownEffect(JsonRecordSchema);

const requireRecord = (value: string | null, message: string) =>
  Effect.fromOption(Option.fromNullishOr(value)).pipe(Effect.mapError(() => new QueryError({ message })));

const getRecord = (recordPersistence: RecordPersistence, recordKey: string, missingMessage: string) =>
  Effect.gen(function* () {
    const key = yield* recordPersistence
      .decodeRecordKey(recordKey)
      .pipe(Effect.mapError((cause) => new QueryError({ message: 'Invalid record key.', cause })));
    const stored = yield* recordPersistence.get(key).pipe(Effect.catch(toQueryError));
    return yield* requireRecord(stored, missingMessage);
  });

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
          })
          .from(auditResultTable)
          .leftJoin(userFlowAuditResultTable, eq(userFlowAuditResultTable.resultId, auditResultTable.id))
          .where(eq(auditResultTable.runId, id))
          .limit(1)
      )[0],
  );
  if (!row) return null;
  if (row.status === 'FAILURE') return { status: 'FAILURE' as const, error: row.error };

  const flowResultRecordKey = yield* requireRecord(
    row.flowResultRecordKey,
    'Successful user-flow result is missing its Lighthouse result record key.',
  );
  const reportHtmlRecordKey = yield* requireRecord(
    row.reportHtmlRecordKey,
    'Successful user-flow result is missing its report record key.',
  );
  const serializedFlowResult = yield* getRecord(records, flowResultRecordKey, 'Stored Lighthouse result is missing.');
  const flowResult = yield* decodeJsonRecord(serializedFlowResult).pipe(
    Effect.mapError((cause) => new QueryError({ message: 'Failed to parse stored Lighthouse result.', cause })),
  );
  const reportHtml = yield* getRecord(records, reportHtmlRecordKey, 'Stored Lighthouse report is missing.');
  const results: CompletedMeasurements = [{ type: 'lighthouse', flowResult, reportHtml }];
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
  const lighthouse = yield* Effect.forEach(results, (result) =>
    Match.value(result).pipe(
      Match.discriminatorsExhaustive('type')({
        lighthouse: ({ flowResult, reportHtml }) =>
          encodeJsonRecord(flowResult).pipe(
            Effect.mapError((cause) => new QueryError({ message: 'Failed to serialize Lighthouse result.', cause })),
            Effect.map((serializedFlowResult) => ({
              row: {
                resultId,
                flowResultRecordKey: records.makeRecordKey(`user-flow-result:${id}`),
                reportHtmlRecordKey: records.makeRecordKey(`user-flow-report:${id}`),
              },
              serializedFlowResult,
              reportHtml,
            })),
          ),
      }),
    ),
  );

  yield* db.run((client) =>
    client.transaction(async (tx) => {
      for (const { row, serializedFlowResult, reportHtml } of lighthouse) {
        await tx.run(sql`INSERT INTO records (key, value) VALUES (${row.flowResultRecordKey}, ${serializedFlowResult})
          ON CONFLICT(key) DO UPDATE SET value=excluded.value`);
        await tx.run(sql`INSERT INTO records (key, value) VALUES (${row.reportHtmlRecordKey}, ${reportHtml})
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
      await tx.insert(userFlowAuditResultTable).values(lighthouse.map(({ row }) => row));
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
