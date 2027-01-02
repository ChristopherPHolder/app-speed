import { CronAuditDispatcherLive, InstalledAuditFeatures, RunnerLifecycle } from '@app-speed/audit/core/api-runtime';
import { DEFAULT_CRON_SETTINGS, type CronSettings, type RunMetrics } from '@app-speed/audit/core/domain';
import {
  auditResultTable,
  auditRunTable,
  AuditRepo,
  CronAuditRepo,
  QueryError,
} from '@app-speed/audit/core/persistence';
import { WorkspaceStore } from '@app-speed/workspace/api-runtime';
import { WorkspaceUnavailable } from '@app-speed/workspace/domain';
import { eq } from 'drizzle-orm';
import { ConfigProvider, Duration, Effect, Layer, Scope } from 'effect';
import { TestClock } from 'effect/testing';

import { openPostgres, type CronServices } from './testing/cron-audits';

const template = '00000000-0000-4000-8000-000000000001';
const metrics = (performance: number): RunMetrics => ({
  values: [{ stepIndex: 0, stepName: 'Open page', stepType: 'navigation', metric: 'performance', value: performance }],
  lighthouseVersion: '13.6.0',
  chromeVersion: '152.0.0.0',
});

describe('CronAuditDispatcher', () => {
  let database: Awaited<ReturnType<typeof openPostgres>>;
  let projects: Set<string> | 'unavailable';
  let readMetrics: (run: string) => RunMetrics | null;
  let activations: number;
  let minutesPerTick: number;
  beforeEach(async () => {
    database = await openPostgres();
    await database.addTemplate(template, 'Checkout');
    projects = new Set(['shop']);
    readMetrics = () => metrics(70);
    activations = 0;
    minutesPerTick = 5;
  }, 30_000);
  afterEach(() => database.close());

  const dispatcher = CronAuditDispatcherLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(InstalledAuditFeatures, {
          getDefinition: () => Effect.die('unused'),
          completeSuccess: () => Effect.die('unused'),
          getMetrics: (_kind, id) => {
            const found = readMetrics(id);
            return found ? Effect.succeed(found) : Effect.fail(new QueryError({ message: 'The record is missing.' }));
          },
        }),
        Layer.succeed(RunnerLifecycle, {
          requestActivation: Effect.sync(() => void activations++),
          requestInactivationIfQueueEmpty: () => Effect.succeed({ shouldTerminate: false }),
        }),
        Layer.succeed(WorkspaceStore, {
          transaction: (use) =>
            use((_schema, _statement, parameters) =>
              projects === 'unavailable'
                ? Effect.fail(new WorkspaceUnavailable({ message: 'No database.' }))
                : Effect.succeed(projects.has(String(parameters?.[0])) ? ([{ id: 'shop' }] as never) : []),
            ),
        } as WorkspaceStore['Service']),
        Layer.effect(
          ConfigProvider.ConfigProvider,
          Effect.sync(() => ConfigProvider.fromUnknown({ CRON_AUDIT_TICK_MS: String(minutesPerTick * 60_000) })),
        ),
      ),
    ),
  );

  const test = (effect: Effect.Effect<unknown, unknown, CronServices | Scope.Scope>) => () =>
    Effect.runPromise(
      effect.pipe(
        Effect.scoped,
        Effect.provide(Layer.mergeAll(Layer.succeedContext(database.services), TestClock.layer())),
      ),
    );
  const create = (settings: Partial<CronSettings> = {}) =>
    Effect.gen(function* () {
      const repo = yield* CronAuditRepo;
      const id = yield* repo.create(
        {
          projectId: 'shop',
          templateId: template,
          settings: { ...DEFAULT_CRON_SETTINGS, ...settings },
          origin: { source: 'portal', accountId: 'chris' },
        },
        10,
      );
      return id ?? expect.fail('The limit was reached.');
    });
  // The database answers in real time, while the clock of the test moves from one tick to the next.
  const settle = Effect.promise(() => database.idle());
  const advance = Effect.fnUntraced(function* (minutes: number) {
    yield* TestClock.adjust(Duration.minutes(minutes - minutesPerTick));
    yield* settle;
    yield* tick;
  });
  const tick = Effect.suspend(() => TestClock.adjust(Duration.minutes(minutesPerTick))).pipe(Effect.andThen(settle));
  const queued = Effect.gen(function* () {
    return yield* (yield* AuditRepo).hasScheduledRuns();
  });
  const finishRun = (result: 'SUCCESS' | 'FAILURE') =>
    Effect.gen(function* () {
      const runs = yield* AuditRepo;
      const run = (yield* runs.claimNextRun()) ?? expect.fail('No sample was queued.');
      if (result === 'FAILURE') yield* runs.completeFailure(run.id, { message: 'Step 2 failed.' }, 10);
      else
        yield* Effect.promise(async () => {
          const completedAt = new Date(0);
          await database.postgres
            .update(auditRunTable)
            .set({ status: 'COMPLETE', completedAt })
            .where(eq(auditRunTable.id, run.id));
          await database.postgres.insert(auditResultTable).values({ runId: run.id, status: 'SUCCESS' });
        });
      yield* tick;
      return run.id;
    });
  const checks = (id: string) =>
    Effect.flatMap(CronAuditRepo, (repo) => repo.listChecks(id, { limit: 10, before: null }));
  const start = Effect.gen(function* () {
    yield* Layer.build(dispatcher);
    yield* settle;
  });

  it(
    'runs the samples one after another and stores the medians',
    test(
      Effect.gen(function* () {
        const id = yield* create();
        yield* start;
        expect(activations).toBe(1);
        const values = new Map<string, number>();
        readMetrics = (run) => metrics(values.get(run) ?? 0);
        for (const value of [37, 69, 68]) {
          expect((yield* checks(id))[0].runs.filter((run) => run.status === 'SCHEDULED')).toHaveLength(1);
          yield* tick;
          values.set((yield* (yield* CronAuditRepo).listRunningChecks())[0].check.runs.at(-1)?.runId ?? '', value);
          yield* finishRun('SUCCESS');
        }
        expect(activations).toBe(3);
        expect(yield* queued).toBe(false);
        const [check] = yield* (yield* CronAuditRepo).listMetrics(id, { since: null, atLeast: 1 });
        expect(check).toMatchObject({
          status: 'SUCCESS',
          lighthouseVersion: '13.6.0',
          chromeVersion: '152.0.0.0',
          metrics: [{ metric: 'performance', median: 68, min: 37, max: 69, sampleCount: 3 }],
        });
        expect(values.get(check.representativeRunId ?? '')).toBe(68);
        yield* advance(5 * 60);
        expect(yield* checks(id)).toHaveLength(1);
        yield* advance(60);
        expect(yield* checks(id)).toHaveLength(2);
      }),
    ),
  );

  it(
    'ends a check early and pauses after three failed checks in a row',
    test(
      Effect.gen(function* () {
        const id = yield* create();
        yield* start;
        for (let failures = 1; failures <= 3; failures++) {
          yield* finishRun('FAILURE');
          yield* finishRun('FAILURE');
          expect(yield* queued).toBe(false);
          expect((yield* checks(id))[0]).toMatchObject({ status: 'FAILURE', runs: [{}, {}] });
          yield* advance(6 * 60);
        }
        expect(yield* (yield* CronAuditRepo).get(id)).toMatchObject({ status: 'PAUSED', pauseReason: 'FAILURES' });
        yield* advance(24 * 60);
        expect(yield* queued).toBe(false);
        expect(yield* checks(id)).toHaveLength(3);
      }),
    ),
  );

  it(
    'succeeds with two of three samples',
    test(
      Effect.gen(function* () {
        const id = yield* create();
        yield* start;
        yield* finishRun('FAILURE');
        yield* finishRun('SUCCESS');
        yield* finishRun('SUCCESS');
        expect((yield* checks(id))[0]).toMatchObject({ status: 'SUCCESS' });
      }),
    ),
  );

  it(
    'waits while the runner is unavailable, and runs one check afterwards',
    test(
      Effect.gen(function* () {
        const id = yield* create({ intervalHours: 1, samples: 1, pauseAfterFailures: 1 });
        yield* start;
        yield* advance(5 * 60);
        expect(yield* checks(id)).toMatchObject([{ status: 'RUNNING', runs: [{ status: 'SCHEDULED' }] }]);
        yield* finishRun('SUCCESS');
        expect(yield* checks(id)).toHaveLength(1);
        yield* advance(60);
        expect(yield* checks(id)).toHaveLength(2);
        expect((yield* (yield* CronAuditRepo).get(id))?.status).toBe('ACTIVE');
      }),
    ),
  );

  it(
    'continues after a restart without repeating a sample, also next to another instance',
    test(
      Effect.gen(function* () {
        const id = yield* create();
        yield* Effect.scoped(Effect.andThen(start, finishRun('SUCCESS')));
        yield* Layer.build(dispatcher);
        yield* Layer.build(dispatcher);
        yield* settle;
        yield* finishRun('SUCCESS');
        yield* finishRun('SUCCESS');
        const [check, ...others] = yield* checks(id);
        expect(check).toMatchObject({ status: 'SUCCESS' });
        expect(check.runs.map((run) => run.sampleNumber)).toEqual([1, 2, 3]);
        expect(others).toEqual([]);
      }),
    ),
  );

  it(
    'retries an unreadable result for five minutes and then counts it as failed',
    test(
      Effect.gen(function* () {
        const id = yield* create({ samples: 1 });
        readMetrics = () => null;
        minutesPerTick = 1;
        yield* start;
        yield* finishRun('SUCCESS');
        yield* advance(3);
        expect((yield* checks(id))[0].status).toBe('RUNNING');
        yield* tick;
        expect((yield* checks(id))[0].status).toBe('FAILURE');
      }),
    ),
  );

  it(
    'starts nothing for a deleted project, and waits while that is unknown',
    test(
      Effect.gen(function* () {
        const repo = yield* CronAuditRepo;
        const id = yield* create();
        projects = 'unavailable';
        yield* start;
        expect(yield* checks(id)).toEqual([]);
        expect((yield* repo.get(id))?.status).toBe('ACTIVE');
        projects = new Set(['shop']);
        yield* tick;
        projects = new Set();
        // The sample that is already queued finishes, but no other follows.
        yield* finishRun('SUCCESS');
        expect(yield* queued).toBe(false);
        expect(yield* repo.get(id)).toMatchObject({ status: 'PAUSED', pauseReason: 'PROJECT_DELETED' });
        expect((yield* checks(id))[0].status).toBe('CANCELLED');
      }),
    ),
  );
});
