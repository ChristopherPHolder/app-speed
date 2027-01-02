import { formatDate } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  LOCALE_ID,
  afterNextRender,
  booleanAttribute,
  computed,
  inject,
  input,
  model,
  signal,
} from '@angular/core';

import type { TrendChartMarker, TrendChartPoint } from './trend-chart.types';
import { nearest, segments, timeTicks, valueTicks } from './trend-scale';

const HEIGHT = 240;
const COMPACT_HEIGHT = 40;
/** Space for a label of the time axis. */
const TIME_LABEL_WIDTH = 72;
const MARKER_LABEL_WIDTH = 128;
/** Dots that are closer than this turn into a thick line. */
const DOT_SPACING = 10;

const defaultFormat = (value: number) => `${Number(value.toPrecision(3))}`;

/**
 * A value over time, with the spread of its measurements, the range it is usually in and what may have caused a
 * change. Gaps stay gaps. Arrow keys move the selection, and hovering previews a point.
 *
 * `compact` draws only the line and the range, for a tile that names the value itself.
 */
@Component({
  selector: 'ui-trend-chart',
  host: { '[class.compact]': 'compact()' },
  template: `
    @if (!compact()) {
      <ul class="legend" aria-hidden="true">
        <li><span class="key line"></span>{{ valueLabel() }}</li>
        @if (hasSpread()) {
          <li><span class="key spread"></span>{{ spreadLabel() }}</li>
        }
        @if (range()) {
          <li><span class="key range"></span>{{ rangeLabel() }}</li>
        }
        @if (failures().length) {
          <li>
            <svg class="key failure" viewBox="-5 -5 10 10"><path [attr.d]="cross" /></svg>{{ failureLabel() }}
          </li>
        }
      </ul>
    }
    <div
      class="plot ui-focus-ring"
      [attr.role]="compact() ? null : 'slider'"
      [attr.aria-hidden]="compact() || null"
      [attr.tabindex]="compact() ? null : 0"
      [attr.aria-label]="compact() ? null : label()"
      [attr.aria-valuemin]="compact() ? null : 1"
      [attr.aria-valuemax]="compact() ? null : points().length"
      [attr.aria-valuenow]="compact() ? null : selectedIndex() + 1"
      [attr.aria-valuetext]="compact() ? null : selectedText()"
      (keydown)="move($event)"
      (pointermove)="preview($event)"
      (pointerleave)="previewed.set(null)"
      (click)="select($event)"
    >
      <svg aria-hidden="true" [attr.viewBox]="'0 0 ' + width() + ' ' + height()" [attr.height]="height()">
        @if (!compact()) {
          @for (tick of yTicks(); track tick) {
            <line
              class="grid"
              [attr.x1]="area().left"
              [attr.x2]="area().right"
              [attr.y1]="y(tick)"
              [attr.y2]="y(tick)"
            />
            <text class="value-tick" [attr.x]="area().left - 8" [attr.y]="y(tick)">{{ format()(tick) }}</text>
          }
          @for (tick of xTicks(); track tick.at) {
            <text class="time-tick" [attr.x]="x(tick.at)" [attr.y]="height() - 6">{{ tick.label }}</text>
          }
        }
        @if (rangeBox(); as box) {
          <rect
            class="range"
            [attr.x]="area().left"
            [attr.width]="area().right - area().left"
            [attr.y]="box.y"
            [attr.height]="box.height"
          />
        }
        @if (!compact()) {
          @for (marker of markerLines(); track $index) {
            <g class="marker">
              <line [attr.x1]="marker.x" [attr.x2]="marker.x" [attr.y1]="0" [attr.y2]="area().bottom" />
              @if (marker.label) {
                <text [attr.x]="marker.textX" y="12" [attr.text-anchor]="marker.anchor">{{ marker.label }}</text>
              }
            </g>
          }
          <path class="spread" [attr.d]="spreadPath()" />
        }
        <path class="line" [attr.d]="linePath()" />
        @if (!compact()) {
          @for (dot of dots(); track dot.id) {
            <circle class="dot" r="4" [attr.cx]="dot.x" [attr.cy]="dot.y" />
          }
          @for (failure of failures(); track failure.id) {
            <path
              class="failure"
              [attr.d]="cross"
              [attr.transform]="'translate(' + failure.x + ' ' + failure.y + ')'"
            />
          }
          @if (active(); as active) {
            <line
              class="crosshair"
              [attr.x1]="active.x"
              [attr.x2]="active.x"
              [attr.y1]="area().top"
              [attr.y2]="area().bottom"
            />
            @if (active.y !== null) {
              <circle class="dot active" r="6" [attr.cx]="active.x" [attr.cy]="active.y" />
            }
          }
        }
      </svg>
      @if (previewed() !== null && active(); as active) {
        <div class="tooltip" aria-hidden="true" [class.before]="active.x > width() / 2" [style.left.px]="active.x">
          <strong>{{ active.title }}</strong>
          @if (active.spread) {
            <span>{{ active.spread }}</span>
          }
          <span>{{ active.time }}</span>
        </div>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .legend {
      display: flex;
      flex-wrap: wrap;
      margin: 0 0 var(--ui-space-3);
      padding: 0;
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-body-small);
      list-style: none;
      gap: var(--ui-space-1) var(--ui-space-4);
    }
    .legend li {
      display: flex;
      align-items: center;
      gap: var(--ui-space-2);
    }
    .key.line {
      width: var(--ui-space-4);
      border-top: 2px solid var(--mat-sys-primary);
    }
    .key.spread {
      height: var(--ui-space-3);
      border-left: 2px solid color-mix(in srgb, var(--mat-sys-primary) 45%, transparent);
    }
    .key.range {
      width: var(--ui-space-4);
      height: var(--ui-space-3);
      background: color-mix(in srgb, var(--mat-sys-primary) 12%, transparent);
    }
    .key.failure {
      width: var(--ui-space-3);
      height: var(--ui-space-3);
    }
    .plot {
      position: relative;
      border-radius: var(--mat-sys-corner-small);
      /* Lets a finger scroll the page, and a horizontal swipe read the values. */
      touch-action: pan-y;
    }
    :host(:not(.compact)) .plot {
      cursor: pointer;
    }
    .plot > svg {
      display: block;
      width: 100%;
      overflow: visible;
    }
    text {
      fill: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-body-small);
      font-variant-numeric: tabular-nums;
    }
    .value-tick {
      text-anchor: end;
      dominant-baseline: middle;
    }
    .time-tick {
      text-anchor: middle;
    }
    .grid {
      stroke: var(--mat-sys-outline-variant);
    }
    rect.range {
      fill: var(--mat-sys-primary);
      fill-opacity: 0.12;
    }
    path.line {
      fill: none;
      stroke: var(--mat-sys-primary);
      stroke-width: 2;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    path.spread {
      stroke: var(--mat-sys-primary);
      stroke-opacity: 0.45;
      stroke-width: 2;
    }
    .dot {
      fill: var(--mat-sys-primary);
      stroke: var(--ui-trend-chart-surface, var(--mat-sys-surface));
      stroke-width: 2;
    }
    .failure {
      fill: none;
      stroke: var(--mat-sys-error);
      stroke-width: 2;
      stroke-linecap: round;
    }
    .marker line {
      stroke: var(--mat-sys-on-surface-variant);
      stroke-dasharray: 6 4;
      stroke-width: 1.5;
    }
    .crosshair {
      stroke: var(--mat-sys-outline);
    }
    .tooltip {
      position: absolute;
      top: 0;
      z-index: 1;
      display: grid;
      padding: var(--ui-space-2) var(--ui-space-3);
      border-radius: var(--mat-sys-corner-small);
      background: var(--mat-sys-inverse-surface);
      color: var(--mat-sys-inverse-on-surface);
      font: var(--mat-sys-body-small);
      white-space: nowrap;
      pointer-events: none;
      transform: translateX(var(--ui-space-3));
    }
    .tooltip.before {
      transform: translateX(calc(-100% - var(--ui-space-3)));
    }
    .tooltip strong {
      font: var(--mat-sys-title-small);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TrendChartComponent {
  /** What is charted. Names the chart for assistive technology. */
  readonly label = input.required<string>();
  /** In chronological order. */
  readonly points = input.required<ReadonlyArray<TrendChartPoint>>();
  readonly range = input<{ readonly low: number; readonly high: number } | null>(null);
  readonly markers = input<ReadonlyArray<TrendChartMarker>>([]);
  /** The end of the value axis, for values with a fixed scale. It starts at zero. */
  readonly max = input<number>();
  readonly format = input<(value: number) => string>(defaultFormat);
  readonly compact = input(false, { transform: booleanAttribute });
  readonly valueLabel = input('Value');
  readonly spreadLabel = input('Lowest to highest');
  readonly rangeLabel = input('Usual range');
  readonly failureLabel = input('Failed');
  /** The selected point. The latest one while it is `null`. */
  readonly selectedId = model<string | null>(null);

  protected readonly cross = 'M-4 -4L4 4M-4 4L4 -4';
  protected readonly width = signal(640);
  protected readonly height = computed(() => (this.compact() ? COMPACT_HEIGHT : HEIGHT));
  protected readonly previewed = signal<number | null>(null);
  private readonly locale = inject(LOCALE_ID);

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const observer = new ResizeObserver(([entry]) => {
        if (entry.contentRect.width > 0) this.width.set(Math.round(entry.contentRect.width));
      });
      observer.observe(host);
      destroyRef.onDestroy(() => observer.disconnect());
    });
  }

  protected readonly yTicks = computed(() => {
    const max = this.max();
    if (max !== undefined) return [0, max / 4, max / 2, (max * 3) / 4, max];
    const values = this.points().flatMap(({ value, high }) => [value ?? 0, high ?? 0]);
    return valueTicks(Math.max(...values, this.range()?.high ?? 0));
  });
  protected readonly area = computed(() => {
    if (this.compact()) return { left: 2, right: this.width() - 2, top: 3, bottom: COMPACT_HEIGHT - 3 };
    const longest = Math.max(...this.yTicks().map((tick) => this.format()(tick).length));
    return { left: longest * 7 + 12, right: this.width() - 8, top: 20, bottom: HEIGHT - 28 };
  });
  private readonly time = computed(() => {
    const points = this.points();
    return { from: points.at(0)?.at ?? 0, to: points.at(-1)?.at ?? 0 };
  });
  /** A tile shows the shape of the line, which disappears on an axis that starts at zero. */
  private readonly values = computed(() => {
    if (!this.compact()) return { from: 0, to: this.yTicks().at(-1) ?? 1 };
    const range = this.range();
    const values = this.points().flatMap(({ value }) => (value === null ? [] : [value]));
    const all = [...values, ...(range ? [range.low, range.high] : [])];
    const [from, to] = all.length > 0 ? [Math.min(...all), Math.max(...all)] : [0, 1];
    return from === to ? { from: from - 1, to: to + 1 } : { from, to };
  });

  protected x(at: number) {
    const { left, right } = this.area();
    const { from, to } = this.time();
    return to === from ? (left + right) / 2 : left + 6 + ((at - from) / (to - from)) * (right - left - 12);
  }
  protected y(value: number) {
    const { top, bottom } = this.area();
    const { from, to } = this.values();
    return bottom - ((Math.min(value, to) - from) / (to - from)) * (bottom - top);
  }

  protected readonly xTicks = computed(() => {
    const { from, to } = this.time();
    const { left, right } = this.area();
    if (this.points().length === 0) return [];
    const { ticks, showsTime } = timeTicks(from, to, Math.max(1, Math.floor((right - left) / TIME_LABEL_WIDTH)));
    return (ticks.length > 0 ? ticks : [from]).map((at) => ({
      at,
      label: this.date(at, showsTime && new Date(at).getHours() !== 0 ? 'HH:mm' : 'MMM d'),
    }));
  });
  protected readonly rangeBox = computed(() => {
    const range = this.range();
    return range && { y: this.y(range.high), height: this.y(range.low) - this.y(range.high) };
  });
  protected readonly linePath = computed(() =>
    segments(this.points())
      .map((segment) => {
        const path = segment.map(({ at, value }) => `${this.x(at)} ${this.y(value)}`).join('L');
        // A zero-length line has round ends, which makes a dot of a single value.
        return segment.length === 1 ? `M${path}h0` : `M${path}`;
      })
      .join(''),
  );
  protected readonly hasSpread = computed(() => this.points().some(({ low, high }) => low !== high));
  protected readonly spreadPath = computed(() =>
    this.points()
      .flatMap(({ at, low, high }) =>
        low === undefined || high === undefined ? [] : [`M${this.x(at)} ${this.y(low)}V${this.y(high)}`],
      )
      .join(''),
  );
  protected readonly dots = computed(() => {
    const { left, right } = this.area();
    const points = this.points();
    if ((right - left) / points.length < DOT_SPACING) return [];
    return points.flatMap(({ id, at, value }) => (value === null ? [] : [{ id, x: this.x(at), y: this.y(value) }]));
  });
  protected readonly failures = computed(() =>
    this.points().flatMap(({ id, at, failed }) => (failed ? [{ id, x: this.x(at), y: this.area().bottom - 8 }] : [])),
  );
  protected readonly markerLines = computed(() => {
    let lastLabel = -Infinity;
    return this.markers().map(({ at, label }) => {
      const x = this.x(at);
      const fits = x - lastLabel >= MARKER_LABEL_WIDTH;
      if (fits) lastLabel = x;
      const before = x > this.width() - MARKER_LABEL_WIDTH;
      return { x, label: fits ? label : null, textX: before ? x - 6 : x + 6, anchor: before ? 'end' : 'start' };
    });
  });

  protected readonly selectedIndex = computed(() => {
    const index = this.points().findIndex(({ id }) => id === this.selectedId());
    return index === -1 ? this.points().length - 1 : index;
  });
  protected readonly active = computed(() => {
    const point = this.points()[this.previewed() ?? this.selectedIndex()];
    return (
      point && { ...this.describe(point), x: this.x(point.at), y: point.value === null ? null : this.y(point.value) }
    );
  });
  protected readonly selectedText = computed(() => {
    const point = this.points()[this.selectedIndex()];
    if (!point) return 'No values yet';
    const { time, title, spread } = this.describe(point);
    return [time, title, spread && `${this.spreadLabel()} ${spread}`].filter(Boolean).join(', ');
  });

  private describe({ at, value, low, high, failed }: TrendChartPoint) {
    const format = this.format();
    return {
      time: this.date(at, 'MMM d, HH:mm'),
      title: value !== null ? format(value) : failed ? this.failureLabel() : 'Not measured',
      spread: low !== undefined && high !== undefined && low !== high ? `${format(low)} – ${format(high)}` : null,
    };
  }

  private date(at: number, format: string) {
    return formatDate(at, format, this.locale);
  }

  protected move(event: KeyboardEvent) {
    if (this.compact()) return;
    const last = this.points().length - 1;
    const current = this.selectedIndex();
    const next = {
      ArrowLeft: current - 1,
      ArrowDown: current - 1,
      ArrowRight: current + 1,
      ArrowUp: current + 1,
      PageUp: current + 10,
      PageDown: current - 10,
      Home: 0,
      End: last,
    }[event.key];
    if (next === undefined || last < 0) return;
    event.preventDefault();
    this.selectedId.set(this.points()[Math.min(last, Math.max(0, next))].id);
  }

  protected preview(event: PointerEvent) {
    if (!this.compact()) this.previewed.set(this.indexAt(event));
  }

  protected select(event: MouseEvent) {
    const index = this.compact() ? null : this.indexAt(event);
    if (index !== null) this.selectedId.set(this.points()[index].id);
  }

  private indexAt({ clientX, currentTarget }: MouseEvent) {
    if (this.points().length === 0 || !(currentTarget instanceof Element)) return null;
    const { left, right } = this.area();
    const { from, to } = this.time();
    const position = (clientX - currentTarget.getBoundingClientRect().left - left - 6) / (right - left - 12);
    return nearest(this.points(), from + position * (to - from));
  }
}
