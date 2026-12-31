import { Schema } from 'effect';
import { describe, expect, it } from 'vitest';

import { PuppeteerReplayUserflowRunnerSchema, UserFlowAuditDefinitionSchema } from './audit.schema';
import { measurementProblem } from './measurement-steps';

const steps = (...names: ReadonlyArray<string>) =>
  names.map((name) => (name === 'navigate' ? { type: name } : { type: 'customStep', step: name }));

describe('measurementProblem', () => {
  it.each([
    [['startTrace', 'navigate', 'stopTrace']],
    [['startTrace', 'stopTrace', 'startTrace', 'stopTrace']],
    [['startNavigation', 'navigate', 'endNavigation', 'startTrace', 'stopTrace', 'snapshot']],
  ])('accepts %j', (names) => {
    expect(measurementProblem(steps(...names))).toBeNull();
  });

  it.each([
    [['navigate'], 'Requires at least one audit step'],
    [['navigate', 'startTrace', 'navigate'], 'Step 2: add a step that stops this trace'],
    [['snapshot', 'stopTrace'], 'Step 2: there is no trace to stop'],
    [['startTrace', 'startTrace', 'stopTrace'], 'Step 2: stop the trace from step 1 before starting another'],
    [['startTrace', 'snapshot', 'stopTrace'], 'Step 2: stop the trace from step 1 before measuring with Lighthouse'],
    [
      ['startTimespan', 'startTrace', 'stopTrace', 'endTimespan'],
      'Step 2: end the Lighthouse measurement from step 1 before starting a trace',
    ],
  ])('explains why %j cannot run', (names, problem) => {
    expect(measurementProblem(steps(...names))).toBe(problem);
  });

  it('keeps accepting Lighthouse steps without a matching end', () => {
    expect(measurementProblem(steps('startNavigation', 'navigate'))).toBeNull();
  });
});

describe('audits with a trace', () => {
  const audit = {
    title: 'Home',
    device: 'mobile',
    throttling: { latencyMs: 150, downloadKbps: 1600, uploadKbps: 750, cpuSlowdown: 4 },
    steps: [
      { type: 'customStep', step: 'startTrace', name: 'Home' },
      { type: 'navigate', url: 'https://example.com' },
      { type: 'customStep', step: 'stopTrace' },
    ],
  };

  it('become replay steps', () => {
    expect(Schema.decodeUnknownSync(PuppeteerReplayUserflowRunnerSchema)(audit)).toEqual({
      ...audit,
      steps: [
        { type: 'customStep', name: 'startTrace', parameters: { name: 'Home' } },
        { type: 'navigate', url: 'https://example.com' },
        { type: 'customStep', name: 'stopTrace' },
      ],
    });
  });

  it('report overlapping measurements when the definition is read', () => {
    expect(() =>
      Schema.decodeUnknownSync(UserFlowAuditDefinitionSchema)({ ...audit, steps: audit.steps.slice(0, 2) }),
    ).toThrow('Step 1: add a step that stops this trace');
  });

  it.each([
    { latencyMs: -1 },
    { downloadKbps: Infinity },
    { cpuSlowdown: 0 },
    { cpuSlowdown: 21 },
    { uploadKbps: undefined },
  ])('reject the throttling %j', (change) => {
    expect(Schema.is(UserFlowAuditDefinitionSchema)({ ...audit, throttling: { ...audit.throttling, ...change } })).toBe(
      false,
    );
  });
});
