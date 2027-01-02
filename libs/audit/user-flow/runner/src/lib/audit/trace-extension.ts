import type { Browser, Page } from 'puppeteer';
import { Schema } from 'effect';

import { CoreRunnerExtension } from '@app-speed/audit/core/runner';
import { ReplayTraceStepSchema, TRACE_STEP_TYPE } from '@app-speed/audit/user-flow/domain';

import type { TraceRecorder } from './trace-recorder';

const decodeTraceStep = Schema.decodeUnknownPromise(ReplayTraceStepSchema);

/** Records the traces that the steps of the journey start and stop. */
export class TraceRunnerExtension extends CoreRunnerExtension {
  constructor(
    browser: Browser,
    page: Page,
    private readonly traces: Pick<TraceRecorder, 'start' | 'stop'>,
    opts?: { timeout?: number },
  ) {
    super(browser, page, opts);
  }

  protected override async runFeatureCustomStep(value: unknown): Promise<void> {
    const step = await decodeTraceStep(value);
    switch (step.name) {
      case TRACE_STEP_TYPE.START_TRACE:
        return this.traces.start(step.parameters?.name);
      case TRACE_STEP_TYPE.STOP_TRACE:
        return this.traces.stop();
    }
  }
}
