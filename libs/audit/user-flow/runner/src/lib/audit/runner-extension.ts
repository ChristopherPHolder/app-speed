import type { Browser, Page } from 'puppeteer';
import type { UserFlow } from 'lighthouse';
import { Schema } from 'effect';

import { CoreRunnerExtension } from '@app-speed/audit/core/runner';
import {
  LIGHTHOUSE_AUDIT_STEP_TYPE,
  ReplayTraceStepSchema,
  ReplayUserflowStepSchema,
  TRACE_STEP_TYPE,
} from '@app-speed/audit/user-flow/domain';

import type { TraceRecorder } from './trace-recorder';

const decodeMeasurementStep = Schema.decodeUnknownPromise(
  Schema.Union([ReplayUserflowStepSchema, ReplayTraceStepSchema]),
);

type Measurements = {
  readonly flow: Pick<UserFlow, 'startNavigation' | 'endNavigation' | 'startTimespan' | 'endTimespan' | 'snapshot'>;
  readonly traces: Pick<TraceRecorder, 'start' | 'stop'>;
  /** Lighthouse removes the throttling of the page whenever it finishes a measurement. */
  readonly restoreThrottling: () => Promise<void>;
};

export class UserFlowRunnerExtension extends CoreRunnerExtension {
  constructor(
    browser: Browser,
    page: Page,
    private readonly measurements: Measurements,
    opts?: { timeout?: number },
  ) {
    super(browser, page, opts);
  }

  protected override async runFeatureCustomStep(value: unknown): Promise<void> {
    const step = await decodeMeasurementStep(value);
    const { flow, traces, restoreThrottling } = this.measurements;
    switch (step.name) {
      case LIGHTHOUSE_AUDIT_STEP_TYPE.START_NAVIGATION:
      case LIGHTHOUSE_AUDIT_STEP_TYPE.START_TIMESPAN:
        return flow[step.name](step.parameters);
      case LIGHTHOUSE_AUDIT_STEP_TYPE.SNAPSHOT:
        await flow.snapshot(step.parameters);
        return restoreThrottling();
      case LIGHTHOUSE_AUDIT_STEP_TYPE.END_NAVIGATION:
      case LIGHTHOUSE_AUDIT_STEP_TYPE.END_TIMESPAN:
        await flow[step.name]();
        return restoreThrottling();
      case TRACE_STEP_TYPE.START_TRACE:
        return traces.start(step.parameters?.name);
      case TRACE_STEP_TYPE.STOP_TRACE:
        return traces.stop();
    }
  }
}
