import { Context, Effect, FileSystem, Layer, type Scope } from 'effect';
import { generateReport, startFlow } from 'lighthouse';

import { RunnerContext, runPuppeteerReplay } from '@app-speed/audit/core/runner';
import {
  type CompletedMeasurement,
  measurementType,
  type PuppeteerReplayUserflowRunnerSchema,
  type UserFlowAuditDefinition,
} from '@app-speed/audit/user-flow/domain';

import { DeviceConfig, lighthouseConfig } from './audit-config';
import { LighthouseRunnerExtension } from './lighthouse-extension';
import { throttlePage } from './throttling';
import { TraceRunnerExtension } from './trace-extension';
import { TraceRecorder } from './trace-recorder';
import { ExperimentalUserFlow, navigationPlan } from '../soft-navigation/flow';

type UserFlowSession = {
  readonly replay: (
    recording: typeof PuppeteerReplayUserflowRunnerSchema.Type,
    timeout: number,
  ) => Effect.Effect<void, unknown>;
  /** What was measured so far. Trace files last as long as the scope. */
  readonly results: Effect.Effect<ReadonlyArray<CompletedMeasurement>, unknown>;
  readonly dispose: Effect.Effect<void>;
};

const startLighthouse = Effect.fn('userFlowDriver.startLighthouse')(function* (audit: UserFlowAuditDefinition) {
  const { browser, page, crashed } = yield* RunnerContext(yield* DeviceConfig(audit.device));
  const flow = yield* Effect.promise(() => startFlow(page, { name: audit.title, config: lighthouseConfig(audit) }));
  let experiment: ExperimentalUserFlow | undefined;

  return {
    replay: (recording, timeout) => {
      experiment = new ExperimentalUserFlow(flow, navigationPlan(recording), timeout);
      return runPuppeteerReplay(
        recording,
        new LighthouseRunnerExtension(browser, page, experiment, { timeout }),
        timeout,
      ).pipe(Effect.raceFirst(crashed));
    },
    results: Effect.gen(function* () {
      // Lighthouse cannot report a flow in which it measured nothing.
      if (flow.createArtifactsJson().gatherSteps.length === 0) return [];
      const flowResult = yield* Effect.tryPromise(() =>
        experiment ? experiment.createFlowResult() : flow.createFlowResult(),
      );
      const reportHtml = yield* Effect.sync(() => generateReport(flowResult, 'html'));
      return [{ type: 'lighthouse', flowResult, reportHtml }];
    }),
    dispose: Effect.sync(() => flow.dispose()),
  } satisfies UserFlowSession;
});

const startTraces = Effect.fn('userFlowDriver.startTraces')(function* (audit: UserFlowAuditDefinition) {
  const fs = yield* FileSystem.FileSystem;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'app-speed-audit-' });
  const { browser, page, crashed } = yield* RunnerContext(yield* DeviceConfig(audit.device));
  const { throttling } = audit;
  if (throttling) yield* Effect.tryPromise(() => throttlePage(page, throttling));
  const recorder = new TraceRecorder(page, directory, throttling);

  return {
    replay: (recording, timeout) =>
      runPuppeteerReplay(recording, new TraceRunnerExtension(browser, page, recorder, { timeout }), timeout).pipe(
        Effect.raceFirst(crashed),
      ),
    results: Effect.gen(function* () {
      yield* Effect.tryPromise(() => recorder.stopInterrupted()).pipe(
        Effect.catch((error) => Effect.logWarning(`The interrupted trace was lost: ${String(error.cause)}`)),
      );
      return recorder.traces;
    }),
    dispose: Effect.void,
  } satisfies UserFlowSession;
});

/** Browser integration boundary; the caller owns the returned session's lifetime. */
export class UserFlowDriver extends Context.Service<
  UserFlowDriver,
  { readonly start: (audit: UserFlowAuditDefinition) => Effect.Effect<UserFlowSession, unknown, Scope.Scope> }
>()('audit/user-flow/Driver') {
  static readonly layer = Layer.effect(UserFlowDriver)(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      return {
        start: (audit) =>
          measurementType(audit.steps) === 'trace'
            ? startTraces(audit).pipe(Effect.provideService(FileSystem.FileSystem, fs))
            : startLighthouse(audit),
      };
    }),
  );
}
