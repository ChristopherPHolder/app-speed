import { findFrameAt, fitRange, rangeAround, zoomRange } from './flame-chart';
import type { TraceFrame } from './trace-report';

const frame = (name: string, start: number, duration: number, depth = 0): TraceFrame => ({
  name,
  type: 'scripting',
  start,
  duration,
  self: duration,
  depth,
});

describe('fitRange', () => {
  it('moves a range back into the axis and keeps its length', () => {
    expect(fitRange({ from: -20, to: 30 }, 100)).toEqual({ from: 0, to: 50 });
    expect(fitRange({ from: 80, to: 130 }, 100)).toEqual({ from: 50, to: 100 });
  });

  it('limits how far one can zoom out and in', () => {
    expect(fitRange({ from: -50, to: 500 }, 100)).toEqual({ from: 0, to: 100 });
    expect(fitRange({ from: 10, to: 10.1 }, 100)).toEqual({ from: 10, to: 10.5 });
  });
});

describe('zoomRange', () => {
  it('keeps the time under the pointer in place', () => {
    expect(zoomRange({ from: 0, to: 100 }, 0.5, 0.2)).toEqual({ from: 10, to: 60 });
    expect(zoomRange({ from: 10, to: 60 }, 2, 0.2)).toEqual({ from: 0, to: 100 });
  });
});

describe('rangeAround', () => {
  it('leaves space on both sides', () => {
    expect(rangeAround({ start: 100, duration: 50 })).toEqual({ from: 98, to: 152 });
  });
});

describe('findFrameAt', () => {
  const frames = [frame('first', 0, 10), frame('narrow', 20, 0.1), frame('below', 2, 5, 1)];

  it('finds the frame of a row', () => {
    expect(findFrameAt(frames, 5, 0, 1)?.name).toBe('first');
    expect(findFrameAt(frames, 5, 1, 1)?.name).toBe('below');
    expect(findFrameAt(frames, 15, 0, 1)).toBeUndefined();
  });

  it('finds a frame that is narrower than the pointer', () => {
    expect(findFrameAt(frames, 20.8, 0, 1)?.name).toBe('narrow');
  });
});
