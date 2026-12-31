import { Context, Effect, FileSystem, Layer, type Scope } from 'effect';
import { generateReport, startFlow } from 'lighthouse';

import { RunnerContext, runPuppeteerReplay } from '@app-speed/audit/core/runner';
import {
  type CompletedMeasurement,
  measurementTypes,
  type PuppeteerReplayUserflowRunnerSchema,
  type UserFlowAuditDefinition,
} from '@app-speed/audit/user-flow/domain';

import { AuditConfig } from './audit-config';
import { UserFlowRunnerExtension } from './runner-extension';
import { throttlePage } from './throttling';
import { TraceRecorder } from './trace-recorder';
import { ExperimentalUserFlow, navigationPlan } from '../soft-navigation/flow';

type UserFlowSession = {
  readonly replay: (
    recording: typeof PuppeteerReplayUserflowRunnerSchema.Type,
    timeout: number,
  ) => Effect.Effect<void, unknown>;
  /** What was measured so far, the type that the journey starts with first. Trace files last as long as the scope. */
  readonly results: Effect.Effect<ReadonlyArray<CompletedMeasurement>, unknown>;
  readonly dispose: Effect.Effect<void>;
};

/** Browser integration boundary; the caller owns the returned flow's lifetime. */
export class UserFlowDriver extends Context.Service<
  UserFlowDriver,
  { readonly start: (audit: UserFlowAuditDefinition) => Effect.Effect<UserFlowSession, unknown, Scope.Scope> }
>()('audit/user-flow/Driver') {
  static readonly layer = Layer.effect(UserFlowDriver)(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      return {
        start: Effect.fn('userFlowDriver.start')(function* (audit) {
          const types = measurementTypes(audit.steps);
          const configuration = yield* AuditConfig(audit);
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'app-speed-audit-' });
          const { browser, page } = yield* RunnerContext(configuration);
          // Audits without either keep Lighthouse's own handling of the page.
          const controlsThrottling = audit.throttling !== undefined || types.includes('trace');
          const restoreThrottling = async () => {
            if (controlsThrottling) await throttlePage(page, audit.throttling);
          };
          yield* Effect.tryPromise(restoreThrottling);
          const flow = yield* Effect.promise(() =>
            startFlow(page, { name: audit.title, config: configuration.lighthousePreset }),
          );
          const traces = new TraceRecorder(page, directory, audit.throttling);
          let experiment: ExperimentalUserFlow | undefined;

          const lighthouseResult = Effect.gen(function* () {
            const flowResult = yield* Effect.tryPromise(() =>
              experiment ? experiment.createFlowResult() : flow.createFlowResult(),
            );
            const reportHtml = yield* Effect.sync(() => generateReport(flowResult, 'html'));
            return { type: 'lighthouse', flowResult, reportHtml } satisfies CompletedMeasurement;
          });

          return {
            replay: (recording, timeout) => {
              experiment = new ExperimentalUserFlow(flow, navigationPlan(recording), timeout);
              return runPuppeteerReplay(
                recording,
                new UserFlowRunnerExtension(
                  browser,
                  page,
                  { flow: experiment, traces, restoreThrottling },
                  { timeout },
                ),
                timeout,
              );
            },
            results: Effect.gen(function* () {
              yield* Effect.tryPromise(() => traces.stopInterrupted()).pipe(
                Effect.catch((error) => Effect.logWarning(`The interrupted trace was lost: ${String(error.cause)}`)),
              );
              // Lighthouse cannot report a flow in which it measured nothing.
              const measured = flow.createArtifactsJson().gatherSteps.length > 0;
              const lighthouse = measured ? [yield* lighthouseResult] : [];
              return types[0] === 'trace' ? [...traces.traces, ...lighthouse] : [...lighthouse, ...traces.traces];
            }),
            dispose: Effect.sync(() => flow.dispose()),
          };
        }),
      };
    }),
  );
}
