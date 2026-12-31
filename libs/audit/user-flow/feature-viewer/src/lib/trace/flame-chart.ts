import type { TraceFrame, WorkType } from './trace-report';

export const FLAME_ROW_HEIGHT = 18;
/** Chrome calls a task long when it blocks the main thread for more than 50 ms. */
export const LONG_TASK_MS = 50;

const SHORTEST_RANGE_MS = 0.5;
const NARROWEST_LABEL = 26;
const LABEL_INSET = 5;

export type TimeRange = { readonly from: number; readonly to: number };

/** Keeps a range within the axis without changing its length, unless it is longer than the axis. */
export const fitRange = ({ from, to }: TimeRange, endMs: number): TimeRange => {
  const length = Math.max(Math.min(SHORTEST_RANGE_MS, endMs), Math.min(endMs, to - from));
  const start = Math.max(0, Math.min(endMs - length, from));
  return { from: start, to: start + length };
};

/** Makes a range `factor` times as long around the point at `anchor`, from 0 at its start to 1 at its end. */
export const zoomRange = ({ from, to }: TimeRange, factor: number, anchor = 0.5): TimeRange => {
  const time = from + (to - from) * anchor;
  return { from: time - (time - from) * factor, to: time + (to - time) * factor };
};

/** A range that shows the work with some space around it. */
export const rangeAround = ({ start, duration }: { start: number; duration: number }): TimeRange => ({
  from: start - duration * 0.04,
  to: start + duration * 1.04,
});

export const isInRange = ({ start, duration }: TraceFrame, { from, to }: TimeRange): boolean =>
  start + duration > from && start < to;

/** `toleranceMs` makes bars that are narrower than a pointer selectable. */
export const findFrameAt = (
  frames: ReadonlyArray<TraceFrame>,
  time: number,
  depth: number,
  toleranceMs: number,
): TraceFrame | undefined => {
  const distance = ({ start, duration }: TraceFrame) => Math.max(start - time, time - start - duration, 0);
  let nearest: TraceFrame | undefined;
  for (const frame of frames) {
    if (frame.depth !== depth || distance(frame) > toleranceMs) continue;
    if (!nearest || distance(frame) < distance(nearest)) nearest = frame;
  }
  return nearest;
};

export type FlameChartColors = Readonly<Record<WorkType | 'text' | 'outline' | 'longTask', string>>;

export type FlameChartView = {
  readonly frames: ReadonlyArray<TraceFrame>;
  readonly range: TimeRange;
  readonly width: number;
  readonly height: number;
  readonly scrollTop: number;
  readonly selected?: TraceFrame;
  readonly hovered?: TraceFrame;
  readonly colors: FlameChartColors;
  readonly font: string;
};

export const drawFlameChart = (context: CanvasRenderingContext2D, view: FlameChartView): void => {
  const { frames, range, width, height, scrollTop, selected, hovered, colors, font } = view;
  const pixelsPerMs = width / (range.to - range.from);
  const position = (time: number) => Math.max(0, Math.min(width, (time - range.from) * pixelsPerMs));
  const barHeight = FLAME_ROW_HEIGHT - 1;

  context.clearRect(0, 0, width, height);
  context.font = font;
  context.textBaseline = 'middle';

  for (const frame of frames) {
    const top = frame.depth * FLAME_ROW_HEIGHT - scrollTop;
    if (top < -FLAME_ROW_HEIGHT || top > height || !isInRange(frame, range)) continue;
    const left = position(frame.start);
    const barWidth = Math.max(0.7, position(frame.start + frame.duration) - left - 0.6);

    context.fillStyle = colors[frame.type];
    context.fillRect(left, top, barWidth, barHeight);
    if (frame.depth === 0 && frame.duration > LONG_TASK_MS) {
      const longFrom = Math.max(left, position(frame.start + LONG_TASK_MS));
      context.fillStyle = colors.longTask;
      context.fillRect(longFrom, top, left + barWidth - longFrom, 3);
    }
    if (barWidth >= NARROWEST_LABEL) {
      context.fillStyle = colors.text;
      context.fillText(
        shorten(context, frame.name, barWidth - 2 * LABEL_INSET),
        left + LABEL_INSET,
        top + barHeight / 2 + 1,
      );
    }
    if (frame === selected || frame === hovered) {
      const line = frame === selected ? 2 : 1;
      context.strokeStyle = colors.outline;
      context.lineWidth = line;
      context.strokeRect(left + line / 2, top + line / 2, Math.max(1, barWidth - line), barHeight - line);
    }
  }
};

const shorten = (context: CanvasRenderingContext2D, text: string, maxWidth: number): string => {
  const { width } = context.measureText(text);
  if (width <= maxWidth) return text;
  const length = Math.floor((text.length * maxWidth) / width) - 1;
  return length > 0 ? `${text.slice(0, length)}…` : '';
};
