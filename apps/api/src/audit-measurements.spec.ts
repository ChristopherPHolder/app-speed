import { readdir, readFile } from 'node:fs/promises';

import { InstalledAuditFeatures } from '@app-speed/audit/core/api-runtime';
import {
  AuditHistoryRepo,
  AuditHistoryRepoLive,
  AuditRepoLive,
  DbClient,
  QueryError,
  RecordPersistenceService,
} from '@app-speed/audit/core/persistence';
import { USER_FLOW_AUDIT_KIND } from '@app-speed/audit/user-flow/domain';
import {
  UserFlowAuditRepo,
  UserFlowAuditRepoLive,
  UserFlowAuditScheduler,
  UserFlowAuditSchedulerLive,
} from '@app-speed/audit/user-flow/persistence';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { Effect, Layer } from 'effect';

import { InstalledAuditFeaturesLive } from './http/InstalledAuditFeatures';

const migrations = new URL('../migrations/', import.meta.url);
const lighthouse = { type: 'lighthouse', flowResult: { steps: [] }, reportHtml: '<h1>Report</h1>' };

const trace = { type: 'trace', name: 'Home', file: 'file-1', sizeBytes: 10, durationMs: 20 };

const recordsLive = Layer.sync(RecordPersistenceService, () => {
  const records = new Map<string, string>();
  return {
    makeRecordKey: (value) => value as never,
    decodeRecordKey: (value) => Effect.succeed(value as never),
    put: (key, value) => Effect.sync(() => void records.set(key, value)),
    get: (key) => Effect.sync(() => records.get(key) ?? null),
  };
});

it('stores measurement types and typed results in Postgres', async () => {
  const client = new PGlite();
  try {
    const files = (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort();
    const migrate = async (names: string[]) => {
      for (const name of names) await client.exec(await readFile(new URL(name, migrations), 'utf8'));
    };
    const added = files.findIndex((name) => name.startsWith('0008_'));
    await migrate(files.slice(0, added));
    await client.exec("INSERT INTO audit_templates(kind,title) VALUES ('user-flow','Existing')");
    await migrate(files.slice(added));

    const db = drizzle(client);
    const run = (f: (current: never) => unknown) =>
      Effect.tryPromise({
        try: async () => f(db as never),
        catch: (cause) => new QueryError({ message: 'Database operation failed', cause }),
      });
    const storage = Layer.merge(Layer.succeed(DbClient)({ run } as never), recordsLive);
    const history = AuditHistoryRepoLive.pipe(Layer.provide(AuditRepoLive));
    const repos = Layer.mergeAll(UserFlowAuditRepoLive, UserFlowAuditSchedulerLive, history).pipe(
      Layer.provide(storage),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const features = yield* InstalledAuditFeatures;
        const repo = yield* UserFlowAuditRepo;
        const scheduler = yield* UserFlowAuditScheduler;
        const complete = Effect.fnUntraced(function* (result: unknown) {
          const id = yield* scheduler.schedule({
            title: 'New',
            device: 'mobile',
            steps: [{ type: 'customStep', step: 'snapshot' }],
          });
          yield* features.completeSuccess(USER_FLOW_AUDIT_KIND, id, result, 1);
          return yield* repo.getResultByRunId(id);
        });

        const expected = { status: 'SUCCESS', results: [lighthouse] };
        expect(yield* complete({ results: [lighthouse] })).toEqual(expected);
        // An audit from before it had to choose one type.
        const mixed = { results: [trace, lighthouse] };
        expect(yield* complete(mixed)).toEqual({ status: 'SUCCESS', ...mixed });
        expect(yield* complete({ results: [trace] })).toEqual({ status: 'SUCCESS', results: [trace] });
        // A runner from before results were typed.
        const { flowResult, reportHtml } = lighthouse;
        expect(yield* complete({ flowResult, reportHtml })).toEqual(expected);

        for (const invalid of [{ results: [] }, { results: [{ ...lighthouse, type: 'unknown' }] }, {}])
          expect((yield* Effect.exit(complete(invalid)))._tag).toBe('Failure');

        const traced = yield* scheduler.schedule({
          title: 'Traced',
          device: 'mobile',
          steps: [
            { type: 'customStep', step: 'startTrace' },
            { type: 'customStep', step: 'stopTrace' },
          ],
        });
        const runs = yield* AuditHistoryRepo;
        const measuring = (measurementType: string) =>
          Effect.map(
            runs.listRunsPage({ limit: 100, cursor: null, status: null, kind: null, measurementType }),
            ({ items }) => items.map(({ id }) => id),
          );
        expect(yield* measuring('trace')).toEqual([traced]);
        expect((yield* measuring('lighthouse')).length).toBeGreaterThan(1);
        expect(yield* measuring('lighthouse')).not.toContain(traced);
        expect(yield* measuring('race')).toEqual([]);

        // Older audits with both types stay under both filters.
        yield* Effect.promise(() =>
          client.exec(`UPDATE audit_templates SET measurement_types = '["lighthouse","trace"]' WHERE title = 'Traced'`),
        );
        expect(yield* measuring('trace')).toEqual([traced]);
        expect(yield* measuring('lighthouse')).toContain(traced);
      }).pipe(Effect.provide(InstalledAuditFeaturesLive.pipe(Layer.provideMerge(repos)))),
    );

    expect(
      (await client.query('SELECT DISTINCT title, measurement_types FROM audit_templates ORDER BY title')).rows,
    ).toEqual([
      { title: 'Existing', measurement_types: ['lighthouse'] },
      { title: 'New', measurement_types: ['lighthouse'] },
      { title: 'Traced', measurement_types: ['lighthouse', 'trace'] },
    ]);
  } finally {
    await client.close();
  }
}, 30000);
