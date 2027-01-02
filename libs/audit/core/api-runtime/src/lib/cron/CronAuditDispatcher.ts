import { Clock, Config, Duration, Effect, Layer, Schema } from 'effect';

import { nextCheckStep, summarizeSamples, type SampleState } from '@app-speed/audit/core/domain';
import {
  AuditRunIdSchema,
  CronAuditRepo,
  type CronAuditRecord,
  type CronCheckWithSamples,
} from '@app-speed/audit/core/persistence';
import { WorkspaceStore } from '@app-speed/workspace/api-runtime';

import { InstalledAuditFeatures } from '../runner/InstalledAuditFeatures.js';
import { RunnerLifecycle } from '../runner/RunnerLifecycle.js';

// Must stay well below RUNNER_IDLE_TIMEOUT_MS, or the runner stops between the samples of a check.
const tickMsConfig = Config.Int('CRON_AUDIT_TICK_MS').pipe(Config.withDefault(5_000));
/** A successful sample whose result cannot be read for this long counts as failed, so that its check can end. */
const UNREADABLE_AFTER_MS = 5 * 60_000;

type SampleRun = CronCheckWithSamples['runs'][number];

const stateOf = ({ status, resultStatus }: SampleRun): SampleState =>
  status !== 'COMPLETE' ? 'PENDING' : resultStatus === 'SUCCESS' ? 'SUCCESS' : 'FAILURE';

/**
 * Starts the checks that are due and moves running ones forward, one sample at a time. Everything it needs is stored,
 * so it continues after a restart, and several API instances can run it at once.
 */
export const CronAuditDispatcherLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const repo = yield* CronAuditRepo;
    const features = yield* InstalledAuditFeatures;
    const lifecycle = yield* RunnerLifecycle;
    const workspaces = yield* WorkspaceStore;
    const tickMs = yield* tickMsConfig;

    const projectExists = (projectId: string) =>
      workspaces
        .transaction((sql) =>
          sql(Schema.Struct({ id: Schema.String }), 'SELECT id FROM projects WHERE id=$1', [projectId]),
        )
        .pipe(Effect.map((projects) => projects.length > 0));

    /** Queues work unless the project is gone. Fails, and is tried again later, while that is unknown. */
    const startFor = Effect.fnUntraced(function* <E>(cronAudit: CronAuditRecord, start: Effect.Effect<boolean, E>) {
      if (!(yield* projectExists(cronAudit.projectId))) return yield* repo.pause(cronAudit.id, 'PROJECT_DELETED');
      if (yield* start) yield* lifecycle.requestActivation;
    });

    /** Reads the values of a sample. One that cannot be read is pending at first, and failed in the end. */
    const readSample = Effect.fnUntraced(function* (cronAudit: CronAuditRecord, run: SampleRun) {
      if (stateOf(run) !== 'SUCCESS') return { run, state: stateOf(run), metrics: null };
      return yield* Schema.decodeEffect(AuditRunIdSchema)(run.runId).pipe(
        Effect.flatMap((id) => features.getMetrics(cronAudit.kind, id)),
        Effect.map((metrics) => ({ run, state: stateOf(run), metrics })),
        Effect.catch((error) =>
          Effect.gen(function* () {
            const waitedMs = (yield* Clock.currentTimeMillis) - (run.completedAt?.getTime() ?? 0);
            const givesUp = waitedMs >= UNREADABLE_AFTER_MS;
            if (givesUp) yield* Effect.logError(`The result of sample ${run.runId} cannot be read: ${error}`);
            return { run, state: givesUp ? ('FAILURE' as const) : ('PENDING' as const), metrics: null };
          }),
        ),
      );
    });

    const finish = Effect.fnUntraced(function* (cronAudit: CronAuditRecord, check: CronCheckWithSamples) {
      const samples = yield* Effect.forEach(check.runs, (run) => readSample(cronAudit, run));
      const step = nextCheckStep(
        check.samples,
        samples.map(({ state }) => state),
      );
      if (step === 'WAIT') return false;
      if (step === 'FAIL') return yield* repo.completeCheck(check.id, { status: 'FAILURE' });
      const succeeded = samples.flatMap(({ run, metrics }) => (metrics ? [{ run, metrics }] : []));
      const { metrics, representative } = summarizeSamples(
        check.samples,
        succeeded.map(({ metrics }) => metrics.values),
      );
      const { run, metrics: measured } = succeeded[representative];
      return yield* repo.completeCheck(check.id, {
        status: 'SUCCESS',
        metrics,
        representativeRunId: run.runId,
        lighthouseVersion: measured.lighthouseVersion,
        chromeVersion: measured.chromeVersion,
      });
    });

    const advance = (cronAudit: CronAuditRecord, check: CronCheckWithSamples) => {
      switch (nextCheckStep(check.samples, check.runs.map(stateOf))) {
        case 'WAIT':
          return Effect.void;
        case 'START_SAMPLE':
          return startFor(cronAudit, repo.queueSample(check.id, check.runs.length + 1));
        case 'FAIL':
          return repo.completeCheck(check.id, { status: 'FAILURE' });
        case 'SUCCEED':
          return finish(cronAudit, check);
      }
    };

    /** A problem with one Cron Audit must not stop the others. */
    const isolated = <A, E, R>(cronAudit: CronAuditRecord, effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.catchCause((cause) => Effect.logError(`Cron Audit ${cronAudit.id} could not continue: ${cause}`)),
      );

    const tick = Effect.gen(function* () {
      const running = yield* repo.listRunningChecks();
      yield* Effect.forEach(running, ({ cronAudit, check }) => isolated(cronAudit, advance(cronAudit, check)));
      const due = yield* repo.listDue();
      yield* Effect.forEach(due, (cronAudit) =>
        isolated(cronAudit, startFor(cronAudit, repo.startDueCheck(cronAudit.id))),
      );
      yield* Effect.annotateCurrentSpan({ 'cron_audit.running': running.length, 'cron_audit.due': due.length });
    }).pipe(
      Effect.withSpan('cron_audit.dispatch'),
      Effect.catchCause((cause) => Effect.logError(`Dispatching Cron Audits failed: ${cause}`)),
    );

    yield* Effect.forkScoped(Effect.forever(tick.pipe(Effect.andThen(Effect.sleep(Duration.millis(tickMs))))));
  }),
);
