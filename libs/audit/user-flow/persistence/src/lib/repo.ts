import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { Clock, Context, Effect, Layer, Match, Option, Schema } from 'effect';

import {
  auditResultTable,
  auditRunTable,
  DbClient,
  QueryError,
  type AuditRunId,
  type AuditTemplateId,
  type RecordPersistence,
  RecordPersistenceError,
  RecordPersistenceService,
} from '@app-speed/audit/core/persistence';
import type { CompletedMeasurements, UserFlowAuditDefinition } from '@app-speed/audit/user-flow/domain';

import { userFlowAuditResultTable, userFlowAuditTemplateTable } from './schema';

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
  const db = yield* DbClient;
  const records = yield* RecordPersistenceService;
  const now = new Date(yield* Clock.currentTimeMillis);
  const resultId = randomUUID();
  const lighthouseRows = yield* Effect.forEach(results, (result) =>
    Match.value(result).pipe(
      Match.discriminatorsExhaustive('type')({
        lighthouse: Effect.fnUntraced(function* ({ flowResult, reportHtml }) {
          const flowResultRecordKey = records.makeRecordKey(`user-flow-result:${id}`);
          const reportHtmlRecordKey = records.makeRecordKey(`user-flow-report:${id}`);
          const serializedFlowResult = yield* encodeJsonRecord(flowResult).pipe(
            Effect.mapError((cause) => new QueryError({ message: 'Failed to serialize Lighthouse result.', cause })),
          );
          yield* records.put(flowResultRecordKey, serializedFlowResult).pipe(Effect.catch(toQueryError));
          yield* records.put(reportHtmlRecordKey, reportHtml).pipe(Effect.catch(toQueryError));
          return { resultId, flowResultRecordKey, reportHtmlRecordKey };
        }),
      }),
    ),
  );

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
      await tx.insert(userFlowAuditResultTable).values(lighthouseRows);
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
