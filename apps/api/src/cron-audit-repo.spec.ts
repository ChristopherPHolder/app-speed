import { DEFAULT_CRON_SETTINGS, type CronSettings } from '@app-speed/audit/core/domain';
import { AuditHistoryRepo, AuditRepo, CronAuditRepo } from '@app-speed/audit/core/persistence';
import { Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';

import { cronDatabases, type CronDatabase, type CronServices } from './testing/cron-audits';

const template = '00000000-0000-4000-8000-000000000001';
const otherTemplate = '00000000-0000-4000-8000-000000000002';
const hours = (count: number) => new Date(count * 3_600_000);
const metric = {
  stepIndex: 0,
  stepName: 'Open page',
  stepType: 'navigation',
  metric: 'performance' as const,
  median: 71,
  min: 69,
  max: 73,
  sampleCount: 3,
};
const success = {
  status: 'SUCCESS' as const,
  metrics: [metric],
  representativeRunId: '00000000-0000-4000-8000-0000000000ff',
  lighthouseVersion: '13.6.0',
  chromeVersion: '152.0.0.0',
};

describe.each(cronDatabases)('Cron Audits in %s', (_name, open) => {
  let database: CronDatabase;
  let project = 0;
  let projectId = '';
  beforeAll(async () => {
    database = await open();
    await database.addTemplate(template, 'Checkout');
    await database.addTemplate(otherTemplate, 'Checkout, new design');
  }, 30_000);
  afterAll(() => database.close());
  beforeEach(() => {
    projectId = `project-${++project}`;
  });
  // Other tests leave active ones behind, and the dispatcher methods are not limited to a project.
  afterEach(() =>
    run(
      Effect.gen(function* () {
        const repo = yield* CronAuditRepo;
        for (const { id } of yield* repo.list(projectId)) yield* repo.remove(id);
        const runs = yield* AuditRepo;
        while (yield* runs.hasScheduledRuns()) yield* failNext;
      }),
    ),
  );

  const run = <A, E>(effect: Effect.Effect<A, E, CronServices>) =>
    Effect.runPromise(
      effect.pipe(Effect.provide(Layer.mergeAll(Layer.succeedContext(database.services), TestClock.layer()))),
    );
  const create = (settings: Partial<CronSettings> = {}, limit = 10) =>
    Effect.gen(function* () {
      const repo = yield* CronAuditRepo;
      return yield* repo.create(
        {
          projectId,
          templateId: template,
          settings: { ...DEFAULT_CRON_SETTINGS, ...settings },
          origin: { source: 'mcp', accountId: 'chris', clientId: 'https://claude.ai', clientName: 'Claude' },
        },
        limit,
      );
    });
  const created = (settings?: Partial<CronSettings>) =>
    Effect.map(create(settings), (id) => id ?? expect.fail('The limit was reached.'));
  // SQLite waits between retries while another transaction writes, which never ends on a clock that stands still.
  const atOnce = <A, E, R>(effects: ReadonlyArray<Effect.Effect<A, E, R>>) =>
    TestClock.withLive(Effect.all(effects, { concurrency: 'unbounded' }));
  const failNext = Effect.gen(function* () {
    const runs = yield* AuditRepo;
    const next = yield* runs.claimNextRun();
    if (next) yield* runs.completeFailure(next.id, { message: 'Step 2 failed.', partialResults: [] }, 10);
    return next;
  });

  it('starts the first check immediately and keeps the anchor afterwards', () =>
    run(
      Effect.gen(function* () {
        const repo = yield* CronAuditRepo;
        const id = yield* created();
        expect(yield* repo.list(projectId)).toEqual([
          {
            id,
            projectId,
            templateId: template,
            kind: 'user-flow',
            title: 'Checkout',
            createdBy: 'chris',
            ...DEFAULT_CRON_SETTINGS,
            status: 'ACTIVE',
            pauseReason: null,
            consecutiveFailures: 0,
            nextDueAt: hours(0),
            createdAt: hours(0),
          },
        ]);
        yield* TestClock.adjust('3 minutes');
        expect((yield* repo.listDue()).map((due) => due.id)).toEqual([id]);
        expect(yield* repo.startDueCheck(id)).toBe(true);
        expect((yield* repo.get(id))?.nextDueAt).toEqual(hours(6));
        expect(yield* repo.listDue()).toEqual([]);
        // A second dispatcher that listed the same Cron Audit as due.
        expect(yield* repo.startDueCheck(id)).toBe(false);

        const [check] = yield* repo.listChecks(id, { limit: 10, before: null });
        expect(check).toMatchObject({ dueAt: hours(0), status: 'RUNNING', samples: 3, templateId: template });
        expect(check.runs).toEqual([
          {
            runId: expect.any(String),
            sampleNumber: 1,
            status: 'SCHEDULED',
            resultStatus: null,
            errorMessage: null,
            completedAt: null,
          },
        ]);
        const runs = yield* AuditRepo;
        expect(yield* runs.claimNextRun()).toMatchObject({
          id: check.runs[0].runId,
          projectId,
          createdBy: 'chris',
          source: 'mcp',
          clientName: 'Claude',
        });
      }),
    ));

  it('creates one check and one run per slot when dispatchers compete', () =>
    run(
      Effect.gen(function* () {
        const repo = yield* CronAuditRepo;
        const id = yield* created();
        const starts = yield* atOnce(Array.from({ length: 5 }, () => repo.startDueCheck(id)));
        expect(starts.filter(Boolean)).toHaveLength(1);
        const [check] = yield* repo.listChecks(id, { limit: 10, before: null });
        const samples = yield* atOnce(Array.from({ length: 5 }, () => repo.queueSample(check.id, 2)));
        expect(samples.filter(Boolean)).toHaveLength(1);
        expect((yield* repo.listChecks(id, { limit: 10, before: null }))[0].runs).toHaveLength(2);
        const completions = yield* atOnce(
          Array.from({ length: 5 }, () => repo.completeCheck(check.id, { status: 'FAILURE' })),
        );
        expect(completions.filter(Boolean)).toHaveLength(1);
        expect((yield* repo.get(id))?.consecutiveFailures).toBe(1);
      }),
    ));

  it('skips a slot while the previous check is running, and the slots of an outage', () =>
    run(
      Effect.gen(function* () {
        const repo = yield* CronAuditRepo;
        const id = yield* created({ intervalHours: 2 });
        yield* repo.startDueCheck(id);
        yield* TestClock.adjust('2 hours');
        expect(yield* repo.startDueCheck(id)).toBe(false);
        expect((yield* repo.get(id))?.nextDueAt).toEqual(hours(4));
        const [{ check, cronAudit }] = yield* repo.listRunningChecks();
        expect(cronAudit.id).toBe(id);
        yield* repo.completeCheck(check.id, success);
        yield* TestClock.adjust('9 hours');
        expect(yield* repo.startDueCheck(id)).toBe(true);
        expect(yield* repo.startDueCheck(id)).toBe(false);
        expect((yield* repo.get(id))?.nextDueAt).toEqual(hours(12));
        expect((yield* repo.listChecks(id, { limit: 10, before: null })).map(({ dueAt }) => dueAt)).toEqual([
          hours(4),
          hours(0),
        ]);
      }),
    ));

  it('pauses after the configured failures in a row, and starts over when resumed', () =>
    run(
      Effect.gen(function* () {
        const repo = yield* CronAuditRepo;
        const id = yield* created({ intervalHours: 1, pauseAfterFailures: 2 });
        const check = (outcome: Parameters<typeof repo.completeCheck>[1]) =>
          Effect.gen(function* () {
            expect(yield* repo.startDueCheck(id)).toBe(true);
            yield* failNext;
            const [running] = yield* repo.listRunningChecks();
            expect(yield* repo.completeCheck(running.check.id, outcome)).toBe(true);
            yield* TestClock.adjust('1 hour');
            return yield* repo.get(id);
          });
        expect(yield* check({ status: 'FAILURE' })).toMatchObject({ status: 'ACTIVE', consecutiveFailures: 1 });
        expect(yield* check(success)).toMatchObject({ status: 'ACTIVE', consecutiveFailures: 0 });
        expect(yield* check({ status: 'FAILURE' })).toMatchObject({ status: 'ACTIVE', consecutiveFailures: 1 });
        expect(yield* check({ status: 'FAILURE' })).toMatchObject({
          status: 'PAUSED',
          pauseReason: 'FAILURES',
          consecutiveFailures: 2,
        });
        expect(yield* repo.listDue()).toEqual([]);
        expect(yield* repo.startDueCheck(id)).toBe(false);
        expect((yield* repo.listChecks(id, { limit: 1, before: null }))[0].runs[0]).toMatchObject({
          resultStatus: 'FAILURE',
          errorMessage: 'Step 2 failed.',
        });

        expect(yield* repo.resume(id, 10)).toBe(true);
        expect(yield* repo.get(id)).toMatchObject({
          status: 'ACTIVE',
          pauseReason: null,
          consecutiveFailures: 0,
          nextDueAt: hours(4),
        });
        expect(yield* repo.startDueCheck(id)).toBe(true);
      }),
    ));

  it('cancels the running check when paused or deleted, without counting a failure', () =>
    run(
      Effect.gen(function* () {
        const repo = yield* CronAuditRepo;
        const id = yield* created();
        yield* repo.startDueCheck(id);
        const [{ check }] = yield* repo.listRunningChecks();
        yield* repo.pause(id, 'USER');
        expect(yield* repo.get(id)).toMatchObject({ status: 'PAUSED', pauseReason: 'USER', consecutiveFailures: 0 });
        expect(yield* repo.listRunningChecks()).toEqual([]);
        expect(yield* repo.queueSample(check.id, 2)).toBe(false);
        expect(yield* repo.completeCheck(check.id, { status: 'FAILURE' })).toBe(false);
        expect((yield* repo.listChecks(id, { limit: 10, before: null }))[0].status).toBe('CANCELLED');
        // The reason of the first pause stays.
        yield* repo.pause(id, 'PROJECT_DELETED');
        expect((yield* repo.get(id))?.pauseReason).toBe('USER');

        yield* TestClock.adjust('1 minute');
        yield* repo.resume(id, 10);
        yield* repo.startDueCheck(id);
        yield* repo.remove(id);
        expect(yield* repo.get(id)).toBeNull();
        expect(yield* repo.list(projectId)).toEqual([]);
        expect(yield* repo.listRunningChecks()).toEqual([]);
        yield* repo.resume(id, 10);
        yield* TestClock.adjust('1 day');
        expect(yield* repo.listDue()).toEqual([]);
      }),
    ));

  it('limits the active Cron Audits of a project, also for simultaneous requests', () =>
    run(
      Effect.gen(function* () {
        const repo = yield* CronAuditRepo;
        const ids = yield* atOnce(Array.from({ length: 4 }, () => create({}, 2)));
        const active = ids.filter((id) => id !== null);
        expect(active).toHaveLength(2);
        yield* repo.pause(active[0], 'USER');
        expect(yield* create({}, 2)).not.toBeNull();
        expect(yield* repo.resume(active[0], 2)).toBe(false);
        expect((yield* repo.get(active[0]))?.status).toBe('PAUSED');
        // Resuming an active one is not another one.
        expect(yield* repo.resume(active[1], 2)).toBe(true);
      }),
    ));

  it('changes the interval from the last check, and the journey for the next one', () =>
    run(
      Effect.gen(function* () {
        const repo = yield* CronAuditRepo;
        const id = yield* created({ intervalHours: 6 });
        yield* repo.update(id, { settings: { ...DEFAULT_CRON_SETTINGS, intervalHours: 12 } });
        // The first check has not started yet and must not be postponed.
        expect((yield* repo.get(id))?.nextDueAt).toEqual(hours(0));
        yield* repo.startDueCheck(id);
        yield* TestClock.adjust('1 hour');
        yield* repo.update(id, { settings: { intervalHours: 2, samples: 5, pauseAfterFailures: 1 } });
        yield* repo.update(id, { templateId: otherTemplate });
        expect(yield* repo.get(id)).toMatchObject({
          intervalHours: 2,
          samples: 5,
          pauseAfterFailures: 1,
          nextDueAt: hours(2),
          templateId: otherTemplate,
          title: 'Checkout, new design',
        });
        expect((yield* repo.listRunningChecks())[0].check).toMatchObject({ samples: 3, templateId: template });
      }),
    ));

  it('returns the values of a range, and always enough checks to compare with', () =>
    run(
      Effect.gen(function* () {
        const repo = yield* CronAuditRepo;
        const id = yield* created({ intervalHours: 1, pauseAfterFailures: 10 });
        expect(yield* repo.listMetrics(id, { since: null, atLeast: 2 })).toEqual([]);
        for (const outcome of [success, success, { status: 'FAILURE' as const }, success]) {
          yield* repo.startDueCheck(id);
          const [{ check }] = yield* repo.listRunningChecks();
          yield* repo.completeCheck(check.id, outcome);
          yield* TestClock.adjust('1 hour');
        }
        yield* repo.startDueCheck(id);
        const dueAt = (since: Date | null, atLeast: number) =>
          Effect.map(repo.listMetrics(id, { since, atLeast }), (checks) => checks.map((check) => check.dueAt));
        expect(yield* dueAt(hours(3), 1)).toEqual([hours(3)]);
        expect(yield* dueAt(hours(3), 2)).toEqual([hours(1), hours(2), hours(3)]);
        expect(yield* dueAt(hours(0), 1)).toHaveLength(4);
        expect(yield* dueAt(null, 1)).toEqual([hours(3)]);
        const [failed, latest] = yield* repo.listMetrics(id, { since: hours(2), atLeast: 1 });
        expect(failed).toMatchObject({ status: 'FAILURE', metrics: [] });
        expect(latest).toMatchObject({ status: 'SUCCESS', lighthouseVersion: '13.6.0', metrics: [metric] });
        const page = yield* repo.listChecks(id, { limit: 2, before: hours(3) });
        expect(page.map((check) => check.dueAt)).toEqual([hours(2), hours(1)]);
      }),
    ));

  it('leaves samples out of the history unless they are requested', () =>
    run(
      Effect.gen(function* () {
        const repo = yield* CronAuditRepo;
        const history = yield* AuditHistoryRepo;
        const id = yield* created();
        yield* repo.startDueCheck(id);
        const list = (includeCronAudits?: boolean) =>
          Effect.map(
            history.listRunsPage({ projectId, includeCronAudits, limit: 10, cursor: null, status: null, kind: null }),
            ({ items }) => items,
          );
        expect(yield* list()).toEqual([]);
        expect(yield* list(true)).toEqual([expect.objectContaining({ cronAuditId: id, title: 'Checkout' })]);
      }),
    ));
});
