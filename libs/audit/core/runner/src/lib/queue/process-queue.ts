import { Clock, Config, Data, Duration, Effect, Exit, Ref, Schedule } from 'effect';
import {
  type AuditClaim,
  claimNextAudit,
  completeAuditRun,
  requestRunnerTermination,
  sendRunnerHeartbeat,
} from './control-plane.effect';
import { AuditExecutor } from '../audit/audit-executor';
import { toErrorPayload } from '../audit/error-payload';

const runnerIdleTimeoutMsConfig = Config.Int('RUNNER_IDLE_TIMEOUT_MS').pipe(Config.withDefault(60_000));
const runnerIdlePollIntervalMsConfig = Config.Int('RUNNER_IDLE_POLL_INTERVAL_MS').pipe(Config.withDefault(5_000));
const runnerAuditTimeoutMsConfig = Config.Int('RUNNER_AUDIT_TIMEOUT_MS').pipe(Config.withDefault(10 * 60_000));
const runnerHeartbeatIntervalMsConfig = Config.Int('RUNNER_HEARTBEAT_INTERVAL_MS').pipe(Config.withDefault(15_000));

class AuditTimeoutError extends Data.TaggedError('AuditTimeoutError')<{ readonly message: string }> {}

type QueueBusyState = { state: 'BUSY'; idleSince: null };
type QueueIdleState = { state: 'IDLE'; idleSince: number };
type QueueState = QueueBusyState | QueueIdleState;

const setBusyState = (stateRef: Ref.Ref<QueueState>) => Ref.set(stateRef, { state: 'BUSY', idleSince: null });

const setIdleState = (stateRef: Ref.Ref<QueueState>, idleSince: number) =>
  Ref.set(stateRef, {
    state: 'IDLE',
    idleSince,
  });

/** Completing a run twice is rejected by the API, so a retry cannot replace a result that was already stored. */
const reportResult = (...args: Parameters<typeof completeAuditRun>) =>
  completeAuditRun(...args).pipe(Effect.retry({ times: 4, schedule: Schedule.exponential('1 second') }));

const processAuditRequest = Effect.fn('runner.queue.processItem')(function* (
  auditRequest: AuditClaim,
  stateRef: Ref.Ref<QueueState>,
  auditTimeoutMs: number,
) {
  const { auditId, kind } = auditRequest;
  yield* setBusyState(stateRef);
  yield* Effect.annotateCurrentSpan({ 'audit.id': auditId });
  const executor = yield* AuditExecutor;
  const [duration, exit] = yield* executor.execute(auditRequest).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(auditTimeoutMs),
      orElse: () =>
        Effect.fail(
          new AuditTimeoutError({
            message: `The audit was stopped because it took longer than ${Duration.format(Duration.millis(auditTimeoutMs))}.`,
          }),
        ),
    }),
    Effect.exit,
    Effect.timed,
  );
  const durationMs = Duration.toMillis(duration);
  yield* Effect.annotateCurrentSpan({ 'audit.duration_ms': durationMs });

  if (Exit.isSuccess(exit)) {
    yield* Effect.annotateCurrentSpan({ 'audit.status': 'SUCCESS' });
    yield* reportResult(auditId, kind, { status: 'SUCCESS', data: exit.value }, durationMs).pipe(
      Effect.catch((cause) =>
        Effect.logError(`Storing the result of ${auditId} failed: ${String(cause)}`).pipe(
          Effect.andThen(
            reportResult(
              auditId,
              kind,
              {
                status: 'FAILURE',
                error: {
                  name: 'AuditResultError',
                  message: 'The audit finished, but its result could not be stored.',
                  stack: '',
                },
              },
              durationMs,
            ),
          ),
        ),
      ),
    );
  } else {
    const error = toErrorPayload(exit.cause);
    yield* Effect.annotateCurrentSpan({
      'audit.status': 'FAILURE',
      'error.name': error.name,
    });
    yield* reportResult(auditId, kind, { status: 'FAILURE', error }, durationMs);
  }

  yield* Effect.log(`Completed processing ${auditId}`);
});

const heartbeatLoop = (stateRef: Ref.Ref<QueueState>, heartbeatIntervalMs: number) =>
  Effect.forever(
    Effect.gen(function* () {
      const state = yield* Ref.get(stateRef);
      yield* sendRunnerHeartbeat({
        state: state.state,
        idleSince: state.idleSince,
      }).pipe(Effect.catch((error) => Effect.logWarning(`Runner heartbeat failed: ${String(error)}`)));
      yield* Effect.sleep(Duration.millis(heartbeatIntervalMs));
    }),
  ).pipe(Effect.withSpan('runner.queue.heartbeatLoop'));

const queueLoop = Effect.fn('runner.queue.loop')(function* (
  stateRef: Ref.Ref<QueueState>,
  idleTimeoutMs: number,
  idlePollIntervalMs: number,
  auditTimeoutMs: number,
) {
  while (true) {
    const auditRequest = yield* claimNextAudit;
    if (auditRequest !== null) {
      // One unreportable run must not stop the queue. The API fails it once it counts as abandoned.
      yield* processAuditRequest(auditRequest, stateRef, auditTimeoutMs).pipe(
        Effect.catch((error) =>
          Effect.logError(`Reporting the result of ${auditRequest.auditId} failed: ${String(error)}`),
        ),
      );
      continue;
    }

    const nowMs = yield* Clock.currentTimeMillis;
    const currentState = yield* Ref.get(stateRef);
    const idleSince = currentState.state === 'IDLE' ? currentState.idleSince : nowMs;
    yield* setIdleState(stateRef, idleSince);

    const idleDurationMs = nowMs - idleSince;
    yield* Effect.annotateCurrentSpan({
      'runner.idle_since': idleSince,
      'runner.idle_duration_ms': idleDurationMs,
      'runner.idle_timeout_ms': idleTimeoutMs,
    });

    if (idleDurationMs >= idleTimeoutMs) {
      yield* Effect.logInfo(`Runner idle for ${idleDurationMs}ms, requesting termination`);
      const shouldTerminate = yield* requestRunnerTermination('IDLE_TIMEOUT');
      if (shouldTerminate) {
        return;
      }

      yield* Effect.logInfo('Runner shutdown request was rejected because work is pending; continuing to poll');
      continue;
    }

    yield* Effect.sleep(Duration.millis(idlePollIntervalMs));
  }
});

export const processQueue = Effect.gen(function* () {
  const idleTimeoutMs = yield* runnerIdleTimeoutMsConfig;
  const idlePollIntervalMs = yield* runnerIdlePollIntervalMsConfig;
  const auditTimeoutMs = yield* runnerAuditTimeoutMsConfig;
  const heartbeatIntervalMs = yield* runnerHeartbeatIntervalMsConfig;
  const stateRef = yield* Ref.make<QueueState>({ state: 'BUSY', idleSince: null });

  yield* Effect.forkScoped(heartbeatLoop(stateRef, heartbeatIntervalMs));
  yield* queueLoop(stateRef, idleTimeoutMs, idlePollIntervalMs, auditTimeoutMs);
}).pipe(Effect.withSpan('runner.queue.runtime'), Effect.scoped);
