import { AuditRepo } from '@app-speed/audit/core/persistence';
import { ConfigProvider, Deferred, Effect, Layer, Ref, Schema } from 'effect';
import { TestClock } from 'effect/testing';
import { describe, expect, it } from 'vitest';

import { RunnerLifecycle, RunnerLifecycleLive } from './RunnerLifecycle.js';
import { RunnerIdSchema, RunnerManager } from './RunnerManager.js';
import { RunnerRegistry } from './RunnerRegistry.js';

const unusedEffect = Effect.die(new Error('unused test stub'));
const testRunnerId = Schema.decodeSync(RunnerIdSchema)('runner-1');

const makeAuditRepoStub = (hasScheduledRuns: () => boolean) => ({
  claimNextRun: () => unusedEffect,
  hasScheduledRuns: () => Effect.succeed(hasScheduledRuns()),
  getQueuePosition: () => unusedEffect,
  completeFailure: () => unusedEffect,
  failAbandonedRuns: () => unusedEffect,
  getRunById: () => unusedEffect,
  share: () => unusedEffect,
  unshare: () => unusedEffect,
  getResultByRunId: () => unusedEffect,
});

const runnerRegistryStub = {
  recordClaimResult: () => Effect.void,
  recordCompletion: () => Effect.void,
  recordHeartbeat: () => Effect.void,
  listActiveRunners: () => Effect.succeed([]),
  listIdleRunnerIds: () => Effect.succeed([]),
  markTerminated: () => Effect.void,
  pruneInactiveRunners: () => Effect.void,
};

describe('RunnerLifecycle', () => {
  it('restarts after activation is requested while shutdown is already in progress', async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          let hasScheduledRuns = false;
          let runnerActive = true;

          const stopStarted = yield* Deferred.make<void>();
          const allowStopToFinish = yield* Deferred.make<void>();
          const runnerStarted = yield* Deferred.make<void>();
          const startCountRef = yield* Ref.make(0);
          const stopCountRef = yield* Ref.make(0);

          const runnerManagerStub = {
            ensureRunnerActive: Effect.gen(function* () {
              runnerActive = true;
              yield* Ref.update(startCountRef, (count) => count + 1);
              yield* Deferred.succeed(runnerStarted, void 0).pipe(Effect.ignore);
            }),
            listActiveRunners: Effect.sync(() =>
              runnerActive ? [{ id: testRunnerId, lastHeartbeatAt: new Date() }] : [],
            ),
            stopUnresponsiveRunner: Effect.void,
            terminateRunner: () =>
              Effect.gen(function* () {
                yield* Ref.update(stopCountRef, (count) => count + 1);
                yield* Deferred.succeed(stopStarted, void 0).pipe(Effect.ignore);
                yield* Deferred.await(allowStopToFinish);
                runnerActive = false;
              }),
          };

          const testLayer = Layer.provideMerge(
            RunnerLifecycleLive,
            Layer.mergeAll(
              Layer.succeed(AuditRepo)(makeAuditRepoStub(() => hasScheduledRuns)),
              Layer.succeed(RunnerManager)(runnerManagerStub),
              Layer.succeed(RunnerRegistry)(runnerRegistryStub),
            ),
          );

          yield* Effect.gen(function* () {
            const lifecycle = yield* RunnerLifecycle;

            const shutdownDecision = yield* lifecycle.requestInactivationIfQueueEmpty('runner-shutdown');
            expect(shutdownDecision.shouldTerminate).toBe(true);

            yield* Deferred.await(stopStarted);

            hasScheduledRuns = true;
            yield* lifecycle.requestActivation;

            yield* Deferred.succeed(allowStopToFinish, void 0);
            yield* Deferred.await(runnerStarted);

            const stopCount = yield* Ref.get(stopCountRef);
            const startCount = yield* Ref.get(startCountRef);

            expect(stopCount).toBe(1);
            expect(startCount).toBe(1);
          }).pipe(Effect.provide(testLayer));
        }),
      ),
    );
  });

  it('rejects shutdown when queued work exists and keeps activation requested', async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const hasScheduledRuns = true;
          let runnerActive = false;

          const runnerStarted = yield* Deferred.make<void>();
          const startCountRef = yield* Ref.make(0);

          const runnerManagerStub = {
            ensureRunnerActive: Effect.gen(function* () {
              runnerActive = true;
              yield* Ref.update(startCountRef, (count) => count + 1);
              yield* Deferred.succeed(runnerStarted, void 0).pipe(Effect.ignore);
            }),
            listActiveRunners: Effect.sync(() =>
              runnerActive ? [{ id: testRunnerId, lastHeartbeatAt: new Date() }] : [],
            ),
            stopUnresponsiveRunner: Effect.void,
            terminateRunner: () => Effect.die(new Error('terminateRunner should not be called')),
          };

          const testLayer = Layer.provideMerge(
            RunnerLifecycleLive,
            Layer.mergeAll(
              Layer.succeed(AuditRepo)(makeAuditRepoStub(() => hasScheduledRuns)),
              Layer.succeed(RunnerManager)(runnerManagerStub),
              Layer.succeed(RunnerRegistry)(runnerRegistryStub),
            ),
          );

          yield* Effect.gen(function* () {
            const lifecycle = yield* RunnerLifecycle;

            const shutdownDecision = yield* lifecycle.requestInactivationIfQueueEmpty('runner-shutdown');
            expect(shutdownDecision.shouldTerminate).toBe(false);

            yield* Deferred.await(runnerStarted);

            const startCount = yield* Ref.get(startCountRef);
            expect(startCount).toBe(1);
          }).pipe(Effect.provide(testLayer));
        }),
      ),
    );
  });
  it('preserves externally started runners until shutdown is explicitly requested', async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          let observations = 0;
          let stops = 0;
          const secondObservation = yield* Deferred.make<void>();
          const afterShutdown = yield* Deferred.make<void>();
          const stopped = yield* Deferred.make<void>();
          const manager = {
            ensureRunnerActive: Effect.void,
            listActiveRunners: Effect.gen(function* () {
              observations++;
              if (observations === 2) yield* Deferred.succeed(secondObservation, void 0);
              if (observations > 3 && stops > 0) yield* Deferred.succeed(afterShutdown, void 0);
              return [{ id: testRunnerId, lastHeartbeatAt: new Date() }];
            }),
            stopUnresponsiveRunner: Effect.void,
            terminateRunner: () =>
              Effect.sync(() => {
                stops++;
              }).pipe(Effect.andThen(Deferred.succeed(stopped, void 0)), Effect.asVoid),
          };
          const layer = RunnerLifecycleLive.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(AuditRepo)(makeAuditRepoStub(() => false)),
                Layer.succeed(RunnerManager)(manager),
                Layer.succeed(RunnerRegistry)(runnerRegistryStub),
                Layer.succeed(
                  ConfigProvider.ConfigProvider,
                  ConfigProvider.fromUnknown({ RUNNER_RECONCILE_INTERVAL_MS: '1' }),
                ),
              ),
            ),
          );
          yield* Effect.gen(function* () {
            const lifecycle = yield* RunnerLifecycle;
            yield* Deferred.await(secondObservation);
            expect(stops).toBe(0);
            expect((yield* lifecycle.requestInactivationIfQueueEmpty('idle-reaper')).shouldTerminate).toBe(true);
            yield* Deferred.await(stopped);
            yield* Deferred.await(afterShutdown);
            // A completed shutdown intent must not terminate a subsequently discovered worker either.
            expect(stops).toBe(1);
          }).pipe(Effect.provide(layer));
        }),
      ),
    );
  });

  describe('when a runner is needed but does not report', () => {
    /** Runs the lifecycle for some minutes, with a runner that reports at `heartbeatAt`. */
    const observe = (
      minutes: number,
      { heartbeatAt, needed = true }: { heartbeatAt: (nowMs: number) => number | null; needed?: boolean },
    ) =>
      Effect.gen(function* () {
        const events: Array<string> = [];
        const manager = {
          ensureRunnerActive: Effect.sync(() => void events.push('start')),
          listActiveRunners: Effect.clockWith((clock) => clock.currentTimeMillis).pipe(
            Effect.map((nowMs) => {
              const at = heartbeatAt(nowMs);
              return at === null ? [] : [{ id: testRunnerId, lastHeartbeatAt: new Date(at) }];
            }),
          ),
          stopUnresponsiveRunner: Effect.sync(() => void events.push('stop')),
          terminateRunner: () => Effect.die(new Error('terminateRunner should not be called')),
        };
        yield* Layer.build(
          RunnerLifecycleLive.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(AuditRepo)(makeAuditRepoStub(() => needed)),
                Layer.succeed(RunnerManager)(manager),
                Layer.succeed(RunnerRegistry)(runnerRegistryStub),
                Layer.succeed(
                  ConfigProvider.ConfigProvider,
                  ConfigProvider.fromUnknown({ RUNNER_RECONCILE_INTERVAL_MS: '60000' }),
                ),
              ),
            ),
          ),
        );
        yield* TestClock.adjust(`${minutes} minutes`);
        return events;
      }).pipe(Effect.scoped, Effect.provide(TestClock.layer()), Effect.runPromise);

    it('restarts it ten minutes after its last heartbeat, and gives it as long to come back', async () => {
      const silent = { heartbeatAt: () => 0 };
      expect(await observe(9, silent)).toEqual([]);
      expect(await observe(10, silent)).toEqual(['stop', 'start']);
      expect(await observe(19, silent)).toEqual(['stop', 'start']);
    });

    it('restarts one that never reported, for example after the API itself restarted', async () => {
      expect(await observe(10, { heartbeatAt: () => null })).toContain('stop');
    });

    it('leaves it alone while it reports, or while no audit waits', async () => {
      expect(await observe(60, { heartbeatAt: (nowMs) => nowMs })).toEqual([]);
      expect(await observe(60, { heartbeatAt: () => 0, needed: false })).toEqual([]);
    });
  });
});
