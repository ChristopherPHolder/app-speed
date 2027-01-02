import { Schema } from 'effect';
import { describe, expect, it } from 'vitest';

import {
  PuppeteerReplayUserflowRunnerSchema,
  StoredUserFlowAuditDefinitionSchema,
  UserFlowAuditDefinitionSchema,
} from './audit.schema';
import { measurementProblem, measurementType } from './measurement-steps';

const steps = (...names: ReadonlyArray<string>) =>
  names.map((name) => (name === 'navigate' ? { type: name } : { type: 'customStep', step: name }));

describe('measurementType', () => {
  it.each([
    [['startNavigation', 'navigate', 'endNavigation', 'snapshot'], 'lighthouse'],
    [['navigate', 'startTrace', 'stopTrace'], 'trace'],
    [['navigate', 'clearCache'], null],
  ])('derives the type of %j', (names, type) => {
    expect(measurementType(steps(...names))).toBe(type);
  });
});

describe('measurementProblem', () => {
  it.each([
    [['startTrace', 'navigate', 'stopTrace']],
    [['startTrace', 'stopTrace', 'startTrace', 'stopTrace']],
    [['startNavigation', 'navigate', 'endNavigation', 'startTimespan', 'endTimespan', 'snapshot']],
  ])('accepts %j', (names) => {
    expect(measurementProblem(steps(...names))).toBeNull();
  });

  it.each([
    [['navigate'], 'Add an audit step or a trace'],
    [['navigate', 'startTrace', 'navigate'], 'Step 2: add a step that stops this trace'],
    [['navigate', 'stopTrace'], 'Step 2: there is no trace to stop'],
    [['startTrace', 'startTrace', 'stopTrace'], 'Step 2: stop the trace from step 1 before starting another'],
    [['startTrace', 'snapshot', 'stopTrace'], 'Step 2: Lighthouse steps and traces need separate audits'],
    [['startTrace', 'stopTrace', 'snapshot'], 'Step 3: Lighthouse steps and traces need separate audits'],
    [['snapshot', 'navigate', 'startTrace', 'stopTrace'], 'Step 3: Lighthouse steps and traces need separate audits'],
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

  it('cannot be scheduled with Lighthouse steps, but are still read when they were', () => {
    const mixed = { ...audit, steps: [...audit.steps, { type: 'customStep', step: 'snapshot' }] };
    expect(() => Schema.decodeUnknownSync(UserFlowAuditDefinitionSchema)(mixed)).toThrow(
      'Step 4: Lighthouse steps and traces need separate audits',
    );
    expect(Schema.decodeUnknownSync(StoredUserFlowAuditDefinitionSchema)(mixed)).toEqual(mixed);
  });

  it('report a trace that is not stopped', () => {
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
