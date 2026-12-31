import { Clock, Config, Duration, Effect, Layer } from 'effect';

import { AuditRepo } from '@app-speed/audit/core/persistence';

// Must be longer than the runner's own limit (RUNNER_AUDIT_TIMEOUT_MS) plus the time it retries reporting a result.
const abandonedAfterMsConfig = Config.Int('AUDIT_ABANDONED_AFTER_MS').pipe(Config.withDefault(15 * 60_000));
const checkIntervalMsConfig = Config.Int('AUDIT_ABANDONED_CHECK_INTERVAL_MS').pipe(Config.withDefault(60_000));

const abandonedError = {
  name: 'AuditAbandonedError',
  message: 'The audit stopped before it could report a result. Run it again.',
  stack: '',
};

/** Fails runs whose runner disappeared, for example because it crashed, ran out of memory or was redeployed. */
export const AbandonedRunReaperLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const repo = yield* AuditRepo;
    const abandonedAfterMs = yield* abandonedAfterMsConfig;
    const checkIntervalMs = yield* checkIntervalMsConfig;

    const reapOnce = Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const failed = yield* repo.failAbandonedRuns(new Date(nowMs - abandonedAfterMs), abandonedError);
      yield* Effect.annotateCurrentSpan({ 'audit.abandoned_count': failed.length });
      if (failed.length > 0) yield* Effect.logWarning(`Failed abandoned audits: ${failed.join(', ')}`);
    }).pipe(
      Effect.withSpan('audit.abandoned.reap'),
      Effect.catchCause((cause) => Effect.logError(`Failing abandoned audits failed: ${cause}`)),
    );

    yield* Effect.forkScoped(
      Effect.forever(reapOnce.pipe(Effect.andThen(Effect.sleep(Duration.millis(checkIntervalMs))))),
    );
  }),
);
