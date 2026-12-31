import { Array, Effect, Match, Schema } from 'effect';

import { type AuditClaim, AuditFiles } from '@app-speed/audit/core/runner';
import {
  type CompletedMeasurement,
  type CompletedMeasurements,
  type MeasurementResult,
  PuppeteerReplayUserflowRunnerSchema,
  UserFlowAuditDefinitionSchema,
  withoutFiles,
} from '@app-speed/audit/user-flow/domain';

import { UserFlowDriver } from './user-flow-driver';

const describeError = (error: unknown) => ({
  name: error instanceof Error ? error.name : 'ReplayExecutionError',
  message: error instanceof Error ? error.message : 'Replay failed.',
  ...(error && typeof error === 'object' && 'diagnostics' in error ? { diagnostics: error.diagnostics } : {}),
});

const failWith = (error: unknown, partialResults: ReadonlyArray<MeasurementResult>) =>
  Effect.fail({ ...describeError(error), ...(partialResults.length > 0 ? { partialResults } : {}) });

/** Moves the files of a result out of the runner's temporary folder, or leaves them out when that fails. */
const storeFiles = Effect.fn('storeFiles')(function* (auditId: string, results: ReadonlyArray<CompletedMeasurement>) {
  const files = yield* AuditFiles;
  let traces = 0;
  const [stored, failures] = yield* Effect.partition(results, (result) =>
    Match.value(result).pipe(
      Match.discriminatorsExhaustive('type')({
        lighthouse: (lighthouse) => Effect.succeed<CompletedMeasurement>(lighthouse),
        trace: (trace) =>
          files
            .store({ auditId, name: `trace-${++traces}.json.gz`, path: trace.file })
            .pipe(Effect.map((file): CompletedMeasurement => ({ ...trace, file }))),
      }),
    ),
  );
  return { failures, stored };
});

export const executeUserFlowAudit = Effect.fn('executeUserFlowAudit')(function* (claim: AuditClaim) {
  const audit = yield* Schema.decodeUnknownEffect(UserFlowAuditDefinitionSchema)(claim.definition);
  const replayRecording = yield* Schema.decodeUnknownEffect(PuppeteerReplayUserflowRunnerSchema)(audit);
  const driver = yield* UserFlowDriver;
  const session = yield* Effect.acquireRelease(driver.start(audit), (session) => session.dispose);
  yield* session.replay(replayRecording, audit.timeout ?? 30_000).pipe(
    Effect.catch((error) =>
      session.results.pipe(
        Effect.timeout('30 seconds'),
        Effect.flatMap((results) => storeFiles(claim.auditId, results).pipe(Effect.timeout('60 seconds'))),
        Effect.map(({ stored }) => stored.map(withoutFiles)),
        Effect.catchCause(() => Effect.succeed([])),
        Effect.flatMap((partialResults) => failWith(error, partialResults)),
      ),
    ),
  );

  const { failures, stored } = yield* storeFiles(claim.auditId, yield* session.results);
  if (Array.isReadonlyArrayNonEmpty(failures)) return yield* failWith(failures[0], stored.map(withoutFiles));
  if (!Array.isArrayNonEmpty(stored)) return yield* failWith(new Error('The audit did not measure anything.'), []);
  return { results: stored satisfies CompletedMeasurements };
}, Effect.scoped);
