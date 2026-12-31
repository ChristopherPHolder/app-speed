import { LIGHTHOUSE_AUDIT_STEP_TYPE } from './lighthouse-userflow/lighthouse-userflow-step-type';
import { TRACE_STEP_TYPE } from './trace/trace-step';

type AnyStep = { readonly type: string; readonly step?: string };

const LIGHTHOUSE_STEPS: ReadonlySet<string> = new Set(Object.values(LIGHTHOUSE_AUDIT_STEP_TYPE));
const LIGHTHOUSE_START: ReadonlySet<string> = new Set([
  LIGHTHOUSE_AUDIT_STEP_TYPE.START_NAVIGATION,
  LIGHTHOUSE_AUDIT_STEP_TYPE.START_TIMESPAN,
]);
const LIGHTHOUSE_END: ReadonlySet<string> = new Set([
  LIGHTHOUSE_AUDIT_STEP_TYPE.END_NAVIGATION,
  LIGHTHOUSE_AUDIT_STEP_TYPE.END_TIMESPAN,
]);

/**
 * Why the measurements of a journey cannot run, or null. Chrome records one trace at a time and Lighthouse records its
 * own, so a trace overlaps neither another trace nor a Lighthouse measurement.
 */
export const measurementProblem = (steps: ReadonlyArray<AnyStep>): string | null => {
  let trace: number | null = null;
  let lighthouse: number | null = null;
  let measures = false;

  for (const [index, { type, step }] of steps.entries()) {
    const ordinal = index + 1;
    if (type !== 'customStep' || step === undefined) continue;

    if (step === TRACE_STEP_TYPE.START_TRACE) {
      if (trace !== null) return `Step ${ordinal}: stop the trace from step ${trace} before starting another`;
      if (lighthouse !== null)
        return `Step ${ordinal}: end the Lighthouse measurement from step ${lighthouse} before starting a trace`;
      trace = ordinal;
      measures = true;
    } else if (step === TRACE_STEP_TYPE.STOP_TRACE) {
      if (trace === null) return `Step ${ordinal}: there is no trace to stop`;
      trace = null;
    } else if (LIGHTHOUSE_STEPS.has(step)) {
      if (trace !== null) return `Step ${ordinal}: stop the trace from step ${trace} before measuring with Lighthouse`;
      if (LIGHTHOUSE_START.has(step)) lighthouse = ordinal;
      if (LIGHTHOUSE_END.has(step)) lighthouse = null;
      measures = true;
    }
  }

  if (trace !== null) return `Step ${trace}: add a step that stops this trace`;
  return measures ? null : 'Requires at least one audit step';
};
