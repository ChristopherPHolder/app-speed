import { describe, expect, it, vi } from 'vitest';
import { LIGHTHOUSE_AUDIT_STEP_TYPE, TRACE_STEP_TYPE } from '@app-speed/audit/user-flow/domain';
import { TraceRunnerExtension } from './trace-extension';

const setup = () => {
  const traces = { start: vi.fn().mockResolvedValue(undefined), stop: vi.fn().mockResolvedValue(undefined) };
  return { traces, extension: new TraceRunnerExtension({} as never, {} as never, traces) };
};

describe('TraceRunnerExtension', () => {
  it('records a trace between its start and stop steps', async () => {
    const { traces, extension } = setup();
    await extension.runStep(
      { type: 'customStep', name: TRACE_STEP_TYPE.START_TRACE, parameters: { name: 'Home' } },
      {} as never,
    );
    expect(traces.start).toHaveBeenCalledWith('Home');
    expect(traces.stop).not.toHaveBeenCalled();

    await extension.runStep({ type: 'customStep', name: TRACE_STEP_TYPE.STOP_TRACE }, {} as never);
    expect(traces.stop).toHaveBeenCalledWith();
  });

  it('does not run Lighthouse steps', async () => {
    const { extension } = setup();
    await expect(
      extension.runStep({ type: 'customStep', name: LIGHTHOUSE_AUDIT_STEP_TYPE.SNAPSHOT }, {} as never),
    ).rejects.toThrow();
  });
});
