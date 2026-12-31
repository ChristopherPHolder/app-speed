import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  type ElementRef,
  inject,
  input,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';
import { MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';

import {
  drawFlameChart,
  findFrameAt,
  fitRange,
  FLAME_ROW_HEIGHT,
  type FlameChartColors,
  isInRange,
  rangeAround,
  type TimeRange,
  zoomRange,
} from './flame-chart';
import { TraceActivityComponent } from './trace-activity.component';
import { axisTicks, fileName, formatDuration, formatTime, hostName, WORK_COLOR, WORK_LABEL } from './trace-format';
import { type TraceFrame, type TraceReport, type TraceTask, WORK_TYPES } from './trace-report';

const MAX_VISIBLE_ROWS = 18;
/** A time label with some space around it. */
const TICK_WIDTH = 80;
const DRAG_THRESHOLD = 4;
const PAN_STEP = 0.2;

type Drag = { readonly x: number; readonly range: TimeRange; moved: boolean };

/** The flame chart of the main thread, with an overview to select a part of it and its longest tasks. */
@Component({
  selector: 'viewer-trace-main-thread',
  imports: [MatIcon, MatIconButton, MatTooltip, TraceActivityComponent],
  templateUrl: './trace-main-thread.component.html',
  styleUrl: './trace-main-thread.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TraceMainThreadComponent {
  readonly report = input.required<TraceReport>();

  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('chart');
  private readonly scroller = viewChild.required<ElementRef<HTMLElement>>('scroller');
  readonly #width = signal(0);
  readonly #scheme = signal(0);
  readonly #hovered = signal<TraceFrame | undefined>(undefined);
  #drag?: Drag;
  #overviewDrag?: number;

  /** Fits the deepest work, and scrolls when that is too deep. */
  protected readonly chartHeight = computed(
    () => Math.min(MAX_VISIBLE_ROWS, rowsOf(this.report().frames)) * FLAME_ROW_HEIGHT,
  );
  protected readonly scrollTop = signal(0);
  /** Starts with the longest task, because the bars of a whole trace are too narrow to read. */
  protected readonly selectedTask = linkedSignal<TraceTask | undefined>(() => this.report().longestTasks[0]);
  protected readonly selected = linkedSignal(() => mainFrame(this.report().frames, this.report().longestTasks[0]));
  protected readonly range = linkedSignal<TimeRange>(() => {
    const { endMs, longestTasks } = this.report();
    return fitRange(longestTasks[0] ? rangeAround(longestTasks[0]) : { from: 0, to: endMs }, endMs);
  });

  protected readonly isWhole = computed(() => this.range().to - this.range().from >= this.report().endMs);
  protected readonly overviewTicks = computed(() => this.#ticks({ from: 0, to: this.report().endMs }));
  protected readonly ticks = computed(() => this.#ticks(this.range()));
  protected readonly window = computed(() => {
    const { from, to } = this.range();
    const { endMs } = this.report();
    return { left: (from / endMs) * 100, width: ((to - from) / endMs) * 100 };
  });
  protected readonly contentHeight = computed(() => {
    const visible = this.report().frames.filter((frame) => isInRange(frame, this.range()));
    return Math.max(this.chartHeight(), rowsOf(visible) * FLAME_ROW_HEIGHT);
  });
  protected readonly details = computed(() => {
    const frame = this.#hovered() ?? this.selected();
    if (!frame) return undefined;
    const { name, type, duration, self, start, url, line } = frame;
    return {
      name,
      type: WORK_LABEL[type],
      total: formatDuration(duration),
      self: formatDuration(self),
      start: formatTime(start),
      source: url ? `${url}${line ? `:${line}` : ''}` : undefined,
    };
  });
  protected readonly tasks = computed(() => {
    const { longestTasks } = this.report();
    return longestTasks.map((task) => ({
      task,
      name: task.url ? fileName(task.url) : WORK_LABEL[task.type],
      host: task.url ? hostName(task.url) : undefined,
      duration: formatDuration(task.duration),
      start: formatTime(task.start),
      width: (task.duration / longestTasks[0].duration) * 100,
      color: WORK_COLOR[task.type],
    }));
  });
  protected readonly legend = WORK_TYPES.map((type) => ({ label: WORK_LABEL[type], color: WORK_COLOR[type] }));

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterRenderEffect({ read: () => this.#observe(destroyRef) });
    afterRenderEffect({ write: () => this.#draw() });
  }

  protected zoom(factor: number, anchor?: number): void {
    this.#show(zoomRange(this.range(), factor, anchor));
  }

  protected showAll(): void {
    this.#show({ from: 0, to: this.report().endMs });
  }

  protected showTask(task: TraceTask): void {
    this.scroller().nativeElement.scrollTop = 0;
    this.#show(rangeAround(task));
    this.selected.set(mainFrame(this.report().frames, task));
    this.selectedTask.set(task);
  }

  protected startDrag(event: PointerEvent): void {
    this.#drag = { x: event.clientX, range: this.range(), moved: false };
    capturePointer(event);
  }

  protected drag(event: PointerEvent): void {
    const drag = this.#drag;
    if (!drag) {
      this.#hovered.set(this.#frameAt(event));
      return;
    }
    const distance = event.clientX - drag.x;
    drag.moved ||= Math.abs(distance) >= DRAG_THRESHOLD;
    if (!drag.moved) return;
    const { from, to } = drag.range;
    const time = (distance / this.#width()) * (to - from);
    this.#show({ from: from - time, to: to - time });
  }

  protected endDrag(event: PointerEvent): void {
    if (this.#drag && !this.#drag.moved) this.selected.set(this.#frameAt(event));
    this.#drag = undefined;
  }

  protected cancelDrag(): void {
    this.#drag = undefined;
    this.#hovered.set(undefined);
  }

  protected zoomToFrame(event: MouseEvent): void {
    const frame = this.#frameAt(event);
    if (frame) this.#select(frame, rangeAround(frame));
  }

  /** Zooms with Ctrl or ⌘, which includes pinching a trackpad. The wheel alone scrolls. */
  protected wheel(event: WheelEvent): void {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    this.zoom(Math.exp(event.deltaY * 0.01), positionIn(event));
  }

  protected key(event: KeyboardEvent): void {
    const { from, to } = this.range();
    const step = (to - from) * PAN_STEP;
    const selected = this.selected();
    const actions: Partial<Record<string, () => void>> = {
      ArrowLeft: () => this.#show({ from: from - step, to: to - step }),
      ArrowRight: () => this.#show({ from: from + step, to: to + step }),
      ArrowUp: () => this.#select(selected && this.#parentOf(selected)),
      ArrowDown: () => this.#select(selected ? this.#childOf(selected) : this.#firstVisible()),
      Enter: () => selected && this.#select(selected, rangeAround(selected)),
      '+': () => this.zoom(0.5),
      '=': () => this.zoom(0.5),
      '-': () => this.zoom(2),
    };
    const action = actions[event.key];
    if (!action || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    action();
  }

  protected startSelection(event: PointerEvent): void {
    this.#overviewDrag = positionIn(event) * this.report().endMs;
    capturePointer(event);
  }

  protected select(event: PointerEvent): void {
    if (this.#overviewDrag === undefined) return;
    const time = positionIn(event) * this.report().endMs;
    if (Math.abs(time - this.#overviewDrag) < this.report().endMs * 0.005) return;
    this.#show({ from: Math.min(time, this.#overviewDrag), to: Math.max(time, this.#overviewDrag) });
  }

  /** A click without a selection moves the visible part. */
  protected endSelection(event: PointerEvent): void {
    const start = this.#overviewDrag;
    this.#overviewDrag = undefined;
    const time = positionIn(event) * this.report().endMs;
    if (start === undefined || Math.abs(time - start) >= this.report().endMs * 0.005) return;
    const half = (this.range().to - this.range().from) / 2;
    this.#show({ from: time - half, to: time + half });
  }

  #show(range: TimeRange): void {
    this.selectedTask.set(undefined);
    this.range.set(fitRange(range, this.report().endMs));
  }

  #select(frame: TraceFrame | undefined, range?: TimeRange): void {
    if (!frame) return;
    this.selected.set(frame);
    if (range || !isInRange(frame, this.range())) this.#show(range ?? rangeAround(frame));
    const scroller = this.scroller().nativeElement;
    const top = frame.depth * FLAME_ROW_HEIGHT;
    const lowest = top - this.chartHeight() + FLAME_ROW_HEIGHT;
    scroller.scrollTop = Math.min(top, Math.max(lowest, scroller.scrollTop));
  }

  #frameAt(event: MouseEvent): TraceFrame | undefined {
    const { from, to } = this.range();
    const { top } = this.canvas().nativeElement.getBoundingClientRect();
    const depth = Math.floor((event.clientY - top + this.scrollTop()) / FLAME_ROW_HEIGHT);
    const pointerMs = (2 * (to - from)) / this.#width();
    return findFrameAt(this.report().frames, from + positionIn(event) * (to - from), depth, pointerMs);
  }

  #parentOf({ start, depth }: TraceFrame): TraceFrame | undefined {
    return this.report()
      .frames.filter((frame) => frame.depth === depth - 1 && frame.start <= start)
      .at(-1);
  }

  #childOf({ start, duration, depth }: TraceFrame): TraceFrame | undefined {
    return this.report()
      .frames.filter((frame) => frame.depth === depth + 1 && frame.start >= start && frame.start < start + duration)
      .reduce<TraceFrame | undefined>(
        (longest, frame) => (frame.duration > (longest?.duration ?? 0) ? frame : longest),
        undefined,
      );
  }

  #firstVisible(): TraceFrame | undefined {
    return this.report().frames.find((frame) => isInRange(frame, this.range()));
  }

  #ticks({ from, to }: TimeRange) {
    const count = Math.max(2, Math.floor(this.#width() / TICK_WIDTH));
    return axisTicks(from, to, count);
  }

  #observe(destroyRef: DestroyRef): void {
    const canvas = this.canvas().nativeElement;
    const size = new ResizeObserver(([{ contentRect }]) => this.#width.set(contentRect.width));
    size.observe(canvas);
    const scheme = matchMedia('(prefers-color-scheme: dark)');
    const redraw = () => this.#scheme.update((version) => version + 1);
    scheme.addEventListener('change', redraw);
    destroyRef.onDestroy(() => {
      size.disconnect();
      scheme.removeEventListener('change', redraw);
    });
  }

  #draw(): void {
    this.#scheme();
    const canvas = this.canvas().nativeElement;
    const width = this.#width();
    const height = this.chartHeight();
    const view = {
      frames: this.report().frames,
      range: this.range(),
      scrollTop: this.scrollTop(),
      selected: this.selected(),
      hovered: this.#hovered(),
    };
    const context = canvas.getContext('2d');
    if (!context || width === 0) return;
    const scale = devicePixelRatio;
    canvas.width = Math.round(width * scale);
    canvas.height = height * scale;
    context.scale(scale, scale);
    drawFlameChart(context, {
      ...view,
      width,
      height,
      colors: readColors(canvas),
      font: getComputedStyle(canvas).font,
    });
  }
}

/** The frame that explains a task: its longest one with a source, or the task itself. */
const mainFrame = (frames: ReadonlyArray<TraceFrame>, task: TraceTask | undefined): TraceFrame | undefined => {
  if (!task) return undefined;
  const end = task.start + task.duration;
  const own = frames.filter(({ start }) => start >= task.start && start < end);
  const longest = (candidates: ReadonlyArray<TraceFrame>) =>
    candidates.reduce<TraceFrame | undefined>(
      (top, frame) => (frame.duration > (top?.duration ?? 0) ? frame : top),
      undefined,
    );
  return longest(own.filter(({ url }) => url && url === task.url)) ?? longest(own);
};

const rowsOf = (frames: ReadonlyArray<TraceFrame>): number =>
  frames.reduce((rows, { depth }) => Math.max(rows, depth + 1), 0);

/** From 0 at the left edge of the element to 1 at its right edge. */
const positionIn = (event: MouseEvent): number => {
  const { left, width } = (event.currentTarget as Element).getBoundingClientRect();
  return width === 0 ? 0 : Math.max(0, Math.min(1, (event.clientX - left) / width));
};

const capturePointer = (event: PointerEvent) => (event.currentTarget as Element).setPointerCapture(event.pointerId);

/** A canvas cannot use CSS variables, so the browser resolves them. */
const readColors = (canvas: HTMLCanvasElement): FlameChartColors => {
  const resolve = (color: string) => {
    canvas.style.color = color;
    return getComputedStyle(canvas).color;
  };
  const colors = {
    scripting: resolve(WORK_COLOR.scripting),
    rendering: resolve(WORK_COLOR.rendering),
    painting: resolve(WORK_COLOR.painting),
    loading: resolve(WORK_COLOR.loading),
    system: resolve(WORK_COLOR.system),
    text: resolve('var(--ui-on-resource)'),
    outline: resolve('var(--mat-sys-on-surface)'),
    longTask: resolve('var(--mat-sys-error)'),
  };
  canvas.style.color = '';
  return colors;
};
