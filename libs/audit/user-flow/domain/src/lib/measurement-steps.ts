import { LIGHTHOUSE_AUDIT_STEP_TYPE } from './lighthouse-userflow/lighthouse-userflow-step-type';
import type { MeasurementType } from './runtime/measurement';
import { TRACE_STEP_TYPE } from './trace/trace-step';

type AnyStep = { readonly type: string; readonly step?: string };

const LIGHTHOUSE_STEPS: ReadonlySet<string> = new Set(Object.values(LIGHTHOUSE_AUDIT_STEP_TYPE));
const TRACE_STEPS: ReadonlySet<string> = new Set(Object.values(TRACE_STEP_TYPE));

const typeOfStep = ({ type, step }: AnyStep): MeasurementType | null => {
  if (type !== 'customStep' || step === undefined) return null;
  if (LIGHTHOUSE_STEPS.has(step)) return 'lighthouse';
  return TRACE_STEPS.has(step) ? 'trace' : null;
};

/** What a journey measures, which its first measurement step decides, or null when it measures nothing. */
export const measurementType = (steps: ReadonlyArray<AnyStep>): MeasurementType | null => {
  for (const step of steps) {
    const type = typeOfStep(step);
    if (type !== null) return type;
  }
  return null;
};

/**
 * Why the measurements of a journey cannot run, or null. An audit uses Lighthouse or records traces, because each would
 * change what the other measures. Chrome records one trace at a time, so traces do not overlap.
 */
export const measurementProblem = (steps: ReadonlyArray<AnyStep>): string | null => {
  const measures = measurementType(steps);
  if (measures === null) return 'Add an audit step or a trace';
  let trace: number | null = null;

  for (const [index, step] of steps.entries()) {
    const ordinal = index + 1;
    const type = typeOfStep(step);
    if (type !== null && type !== measures) return `Step ${ordinal}: Lighthouse steps and traces need separate audits`;

    if (step.step === TRACE_STEP_TYPE.START_TRACE) {
      if (trace !== null) return `Step ${ordinal}: stop the trace from step ${trace} before starting another`;
      trace = ordinal;
    } else if (step.step === TRACE_STEP_TYPE.STOP_TRACE) {
      if (trace === null) return `Step ${ordinal}: there is no trace to stop`;
      trace = null;
    }
  }

  return trace === null ? null : `Step ${trace}: add a step that stops this trace`;
};
