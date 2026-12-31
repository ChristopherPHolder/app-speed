import { assert, describe, layer } from '@effect/vitest';
import { Cause, Context, Deferred, Effect, Exit, Fiber, Layer, Ref, Result } from 'effect';
import { TestClock } from 'effect/testing';

import { AuditKindSchema } from '@app-speed/audit/core/domain';
import { type AuditClaim, AuditFileError, AuditFiles } from '@app-speed/audit/core/runner';
import type { CompletedMeasurement } from '@app-speed/audit/user-flow/domain';

import { executeUserFlowAudit } from './process-audit';
import { UserFlowDriver } from './user-flow-driver';

const claim: AuditClaim = {
  auditId: 'audit-1',
  kind: AuditKindSchema.make('user-flow'),
  definition: {
    title: 'Navigation audit',
    device: 'mobile',
    steps: [{ type: 'customStep', step: 'startNavigation', name: 'Initial navigation' }],
  },
};
const lighthouse: CompletedMeasurement = {
  type: 'lighthouse',
  flowResult: { name: 'Navigation audit', steps: [] },
  reportHtml: '<html>report</html>',
};
const trace = (name: string): CompletedMeasurement => ({
  type: 'trace',
  name,
  file: `/tmp/${name}.json.gz`,
  sizeBytes: 10,
  durationMs: 5,
});
const replayFailure = new Error('net::ERR_NAME_NOT_RESOLVED');
const setupFailure = new Error('flow setup failed');

type Scenario =
  | 'success'
  | 'traces'
  | 'replay failure with traces'
  | 'nothing measured'
  | 'replay failure'
  | 'pending navigation'
  | 'setup failure'
  | 'replay and result failure';

class DriverState extends Context.Service<
  DriverState,
  {
    readonly events: Ref.Ref<ReadonlyArray<string>>;
    readonly navigationStarted: Deferred.Deferred<void>;
  }
>()('test/UserFlowDriverState') {
  static readonly layer = Layer.effect(DriverState)(
    Effect.gen(function* () {
      return {
        events: yield* Ref.make<ReadonlyArray<string>>([]),
        navigationStarted: yield* Deferred.make<void>(),
      };
    }),
  );
}

const measured: Partial<Record<Scenario, ReadonlyArray<CompletedMeasurement>>> = {
  traces: [trace('Home'), trace('Checkout'), lighthouse],
  'replay failure with traces': [trace('Home')],
  'nothing measured': [],
};

const filesLayer = Layer.succeed(AuditFiles)({ store: ({ auditId, name }) => Effect.succeed(`${auditId}/${name}`) });

// Each layer invocation owns fresh state; no module mocks or shared test mutation.
const driverLayer = (scenario: Scenario) =>
  Layer.effect(UserFlowDriver)(
    Effect.gen(function* () {
      const state = yield* DriverState;
      const record = (event: string) => Ref.update(state.events, (events) => [...events, event]);

      return {
        start: Effect.fn(function* () {
          yield* Effect.acquireRelease(record('browser opened'), () => record('browser closed'));
          if (scenario === 'setup failure') return yield* Effect.fail(setupFailure);
          return {
            replay: () =>
              Effect.gen(function* () {
                yield* Deferred.succeed(state.navigationStarted, undefined);
                if (scenario.startsWith('replay')) return yield* Effect.fail(replayFailure);
                if (scenario === 'pending navigation') return yield* Effect.never;
              }),
            results:
              scenario === 'replay and result failure'
                ? Effect.die('report unavailable')
                : record('report generated').pipe(Effect.as(measured[scenario] ?? [lighthouse])),
            dispose: record('flow disposed'),
          };
        }),
      };
    }),
  ).pipe(Layer.provideMerge(DriverState.layer), Layer.merge(filesLayer));

describe('executeUserFlowAudit resource lifetime', () => {
  layer(driverLayer('success'))('successful replay', (it) => {
    it.effect('produces the report before releasing the flow and browser', () =>
      Effect.gen(function* () {
        const state = yield* DriverState;
        const result = yield* executeUserFlowAudit(claim);

        assert.deepEqual(result, { results: [lighthouse] });
        assert.deepEqual(yield* Ref.get(state.events), [
          'browser opened',
          'report generated',
          'flow disposed',
          'browser closed',
        ]);
      }),
    );
  });

  layer(driverLayer('replay failure'))('failed navigation', (it) => {
    it.effect('preserves completed results on replay failure before releasing resources', () =>
      Effect.gen(function* () {
        const state = yield* DriverState;
        const result = yield* executeUserFlowAudit(claim).pipe(Effect.result);

        assert.isTrue(Result.isFailure(result));
        if (Result.isFailure(result))
          assert.deepEqual(result.failure, {
            name: 'Error',
            message: replayFailure.message,
            partialResults: [{ type: 'lighthouse', flowResult: { name: 'Navigation audit', steps: [] } }],
          });
        assert.deepEqual(yield* Ref.get(state.events), [
          'browser opened',
          'report generated',
          'flow disposed',
          'browser closed',
        ]);
      }),
    );
  });

  layer(driverLayer('replay and result failure'))('failed partial recovery', (it) => {
    it.effect('keeps the replay failure when Lighthouse cannot produce a partial report', () =>
      Effect.gen(function* () {
        const state = yield* DriverState;
        const result = yield* executeUserFlowAudit(claim).pipe(Effect.result);
        assert.isTrue(Result.isFailure(result));
        if (Result.isFailure(result))
          assert.deepEqual(result.failure, { name: 'Error', message: replayFailure.message });
        assert.deepEqual(yield* Ref.get(state.events), ['browser opened', 'flow disposed', 'browser closed']);
      }),
    );
  });

  layer(driverLayer('pending navigation'))('interrupted navigation', (it) => {
    it.effect('interrupts pending replay and releases the flow before the browser', () =>
      Effect.gen(function* () {
        const state = yield* DriverState;
        const fiber = yield* executeUserFlowAudit(claim).pipe(Effect.forkChild);
        yield* Deferred.await(state.navigationStarted);
        assert.deepEqual(yield* Ref.get(state.events), ['browser opened']);

        yield* Fiber.interrupt(fiber);
        const exit = yield* Fiber.await(fiber);

        assert.isTrue(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause));
        assert.deepEqual(yield* Ref.get(state.events), ['browser opened', 'flow disposed', 'browser closed']);
      }),
    );
  });

  layer(driverLayer('pending navigation'))('timed out navigation', (it) => {
    it.effect('returns a timeout error after releasing the pending flow and browser', () =>
      Effect.gen(function* () {
        const state = yield* DriverState;
        const fiber = yield* executeUserFlowAudit(claim).pipe(
          Effect.timeout('1 second'),
          Effect.result,
          Effect.forkChild,
        );
        yield* Deferred.await(state.navigationStarted);
        yield* TestClock.adjust('1 second');
        const result = yield* Fiber.join(fiber);

        assert.isTrue(Result.isFailure(result) && Cause.isTimeoutError(result.failure));
        assert.deepEqual(yield* Ref.get(state.events), ['browser opened', 'flow disposed', 'browser closed']);
      }),
    );
  });

  layer(driverLayer('setup failure'))('failed flow acquisition', (it) => {
    it.effect('preserves the setup error and closes only the acquired browser', () =>
      Effect.gen(function* () {
        const state = yield* DriverState;
        const result = yield* executeUserFlowAudit(claim).pipe(Effect.result);

        assert.isTrue(Result.isFailure(result) && result.failure === setupFailure);
        assert.deepEqual(yield* Ref.get(state.events), ['browser opened', 'browser closed']);
      }),
    );
  });
});

describe('executeUserFlowAudit trace files', () => {
  layer(driverLayer('traces'))('stored traces', (it) => {
    it.effect('replaces the local paths with the references of the stored files', () =>
      Effect.gen(function* () {
        const { results } = yield* executeUserFlowAudit(claim);
        assert.deepEqual(results, [
          { ...trace('Home'), file: 'audit-1/trace-1.json.gz' },
          { ...trace('Checkout'), file: 'audit-1/trace-2.json.gz' },
          lighthouse,
        ]);
      }),
    );

    it.effect('fails with what could be stored when a file is refused', () =>
      Effect.gen(function* () {
        const result = yield* executeUserFlowAudit(claim).pipe(
          Effect.provideService(AuditFiles, {
            store: ({ name }) =>
              name === 'trace-1.json.gz'
                ? Effect.fail(new AuditFileError({ message: 'The trace is too large.' }))
                : Effect.succeed('stored'),
          }),
          Effect.result,
        );
        assert.isTrue(Result.isFailure(result));
        if (Result.isFailure(result))
          assert.deepEqual(result.failure, {
            name: 'AuditFileError',
            message: 'The trace is too large.',
            partialResults: [
              { ...trace('Checkout'), file: 'stored' },
              { type: 'lighthouse', flowResult: { name: 'Navigation audit', steps: [] } },
            ],
          });
      }),
    );
  });

  layer(driverLayer('replay failure with traces'))('failed journey', (it) => {
    it.effect('keeps the traces recorded before the failure', () =>
      Effect.gen(function* () {
        const result = yield* executeUserFlowAudit(claim).pipe(Effect.result);
        assert.isTrue(Result.isFailure(result));
        if (Result.isFailure(result))
          assert.deepEqual(result.failure, {
            name: 'Error',
            message: replayFailure.message,
            partialResults: [{ ...trace('Home'), file: 'audit-1/trace-1.json.gz' }],
          });
      }),
    );
  });

  layer(driverLayer('nothing measured'))('empty journey', (it) => {
    it.effect('fails instead of completing without a result', () =>
      Effect.gen(function* () {
        const result = yield* executeUserFlowAudit(claim).pipe(Effect.result);
        assert.isTrue(Result.isFailure(result));
        if (Result.isFailure(result))
          assert.deepEqual(result.failure, { name: 'Error', message: 'The audit did not measure anything.' });
      }),
    );
  });
});
