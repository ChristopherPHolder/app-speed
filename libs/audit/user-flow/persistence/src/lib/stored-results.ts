import { Effect, Match, Option, Schema } from 'effect';

import {
  QueryError,
  type AuditRunId,
  type RecordPersistence,
  type RecordPersistenceError,
} from '@app-speed/audit/core/persistence';
import type { CompletedMeasurement, CompletedMeasurements } from '@app-speed/audit/user-flow/domain';

import type { StoredMeasurement, userFlowAuditResultTable } from './schema';

type ResultColumns = Pick<
  typeof userFlowAuditResultTable.$inferSelect,
  'flowResultRecordKey' | 'reportHtmlRecordKey' | 'results'
>;

const JsonRecordSchema = Schema.fromJsonString(Schema.Unknown);
const encodeJsonRecord = Schema.encodeUnknownEffect(JsonRecordSchema);
const decodeJsonRecord = Schema.decodeUnknownEffect(JsonRecordSchema);

export const toQueryError = (error: RecordPersistenceError) =>
  new QueryError({ message: `Record persistence ${error.operation} failed: ${error.message}`, cause: error });

const requireRecord = (value: string | null, message: string) =>
  Effect.fromOption(Option.fromNullishOr(value)).pipe(Effect.mapError(() => new QueryError({ message })));

const getRecord = Effect.fnUntraced(function* (records: RecordPersistence, recordKey: string, missingMessage: string) {
  const key = yield* records
    .decodeRecordKey(recordKey)
    .pipe(Effect.mapError((cause) => new QueryError({ message: 'Invalid record key.', cause })));
  const stored = yield* records.get(key).pipe(Effect.catch(toQueryError));
  return yield* requireRecord(stored, missingMessage);
});

const loadLighthouse = Effect.fnUntraced(function* (records: RecordPersistence, row: ResultColumns) {
  const flowResultKey = yield* requireRecord(
    row.flowResultRecordKey,
    'Successful user-flow result is missing its Lighthouse result record key.',
  );
  const reportHtmlKey = yield* requireRecord(
    row.reportHtmlRecordKey,
    'Successful user-flow result is missing its report record key.',
  );
  const serialized = yield* getRecord(records, flowResultKey, 'Stored Lighthouse result is missing.');
  const flowResult = yield* decodeJsonRecord(serialized).pipe(
    Effect.mapError((cause) => new QueryError({ message: 'Failed to parse stored Lighthouse result.', cause })),
  );
  const reportHtml = yield* getRecord(records, reportHtmlKey, 'Stored Lighthouse report is missing.');
  return { type: 'lighthouse', flowResult, reportHtml } satisfies CompletedMeasurement;
});

/** Reads the results that a row lists, including the Lighthouse content from its records. */
export const loadResults = Effect.fn('db.userFlow.loadResults')(function* (
  records: RecordPersistence,
  row: ResultColumns,
) {
  const [first, ...rest] = row.results ?? [];
  const load = (stored: StoredMeasurement): Effect.Effect<CompletedMeasurement, QueryError> =>
    stored.type === 'lighthouse' ? loadLighthouse(records, row) : Effect.succeed(stored);
  const results: CompletedMeasurements = [
    yield* load(first ?? { type: 'lighthouse' }),
    ...(yield* Effect.forEach(rest, load)),
  ];
  return results;
});

/** Splits results into the columns of their row and the records that hold the large Lighthouse content. */
export const prepareResults = Effect.fn('db.userFlow.prepareResults')(function* (
  records: RecordPersistence,
  id: AuditRunId,
  results: CompletedMeasurements,
) {
  const flowResultRecordKey = records.makeRecordKey(`user-flow-result:${id}`);
  const reportHtmlRecordKey = records.makeRecordKey(`user-flow-report:${id}`);
  const prepared = yield* Effect.forEach(results, (result) =>
    Match.value(result).pipe(
      Match.discriminatorsExhaustive('type')({
        lighthouse: ({ type, flowResult, reportHtml }) =>
          encodeJsonRecord(flowResult).pipe(
            Effect.mapError((cause) => new QueryError({ message: 'Failed to serialize Lighthouse result.', cause })),
            Effect.map((serialized) => ({
              stored: { type } as StoredMeasurement,
              contents: [
                { key: flowResultRecordKey, value: serialized },
                { key: reportHtmlRecordKey, value: reportHtml },
              ],
            })),
          ),
        trace: (trace) => Effect.succeed({ stored: trace as StoredMeasurement, contents: [] }),
      }),
    ),
  );
  const contents = prepared.flatMap(({ contents }) => contents);
  const columns: ResultColumns = {
    flowResultRecordKey: contents.length > 0 ? flowResultRecordKey : null,
    reportHtmlRecordKey: contents.length > 0 ? reportHtmlRecordKey : null,
    results: prepared.map(({ stored }) => stored),
  };
  return { columns, contents };
});
