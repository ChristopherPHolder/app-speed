import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, signal } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatChipListbox, MatChipOption } from '@angular/material/chips';
import { MatIcon } from '@angular/material/icon';

import { placeMarkers } from './place-markers';
import { TraceActivityComponent } from './trace-activity.component';
import {
  axisTicks,
  fileName,
  formatBytes,
  formatDuration,
  formatTime,
  RESOURCE_COLOR,
  RESOURCE_LABEL,
} from './trace-format';
import { RESOURCE_TYPES, type ResourceType, type TraceReport, type TraceRequest } from './trace-report';
import { TraceRequestDetailsComponent } from './trace-request-details.component';

const COLLAPSED_ROWS = 24;
const TICKS = 6;

/** Every request on the time axis of the page, below what was on screen and what the main thread did. */
@Component({
  selector: 'viewer-trace-waterfall',
  imports: [MatButton, MatChipListbox, MatChipOption, MatIcon, TraceActivityComponent, TraceRequestDetailsComponent],
  templateUrl: './trace-waterfall.component.html',
  styleUrl: './trace-waterfall.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TraceWaterfallComponent {
  readonly report = input.required<TraceReport>();

  protected readonly type = signal<ResourceType | 'all'>('all');
  protected readonly showAll = signal(false);
  protected readonly opened = linkedSignal<TraceRequest | undefined>(() => (this.report(), undefined));
  protected readonly pointer = signal<{ left: number; label: string } | undefined>(undefined);

  protected readonly types = computed(() => {
    const present = new Set(this.report().requests.map(({ type }) => type));
    return RESOURCE_TYPES.filter((type) => present.has(type)).map((type) => ({
      type,
      label: RESOURCE_LABEL[type],
      color: RESOURCE_COLOR[type],
    }));
  });
  readonly #rows = computed(() =>
    this.report().requests.map((request, index) => ({ ...this.#bar(request), request, number: index + 1 })),
  );
  protected readonly matching = computed(() => {
    const type = this.type();
    return this.#rows().filter(({ request }) => type === 'all' || request.type === type);
  });
  protected readonly rows = computed(() =>
    this.showAll() ? this.matching() : this.matching().slice(0, COLLAPSED_ROWS),
  );
  protected readonly summary = computed(() => {
    const matching = this.matching();
    const bytes = matching.reduce((sum, { request }) => sum + request.bytes, 0);
    return `${matching.length} ${matching.length === 1 ? 'request' : 'requests'}, ${formatBytes(bytes)}`;
  });
  protected readonly ticks = computed(() => axisTicks(0, this.report().endMs, TICKS));
  protected readonly markers = computed(() => placeMarkers(this.report().markers, this.report().endMs));
  protected readonly markerRows = computed(() => Math.max(1, ...this.markers().map(({ row }) => row + 1)));
  protected readonly screenshots = computed(() =>
    this.report().screenshots.map(({ src, at }) => ({ src, alt: `Page at ${formatTime(at)}` })),
  );

  protected toggle(request: TraceRequest): void {
    this.opened.update((opened) => (opened === request ? undefined : request));
  }

  protected showTime(event: PointerEvent, plot: HTMLElement): void {
    const { left, width } = plot.getBoundingClientRect();
    const position = (event.clientX - left) / width;
    this.pointer.set(
      position >= 0 && position <= 1
        ? { left: position * 100, label: formatTime(position * this.report().endMs) }
        : undefined,
    );
  }

  #percent(time: number): number {
    return Math.min(100, (time / this.report().endMs) * 100);
  }

  #bar(request: TraceRequest) {
    const { url, type, start, sent, firstByte, end, dns, connect } = request;
    const connecting = Math.max(start, sent - dns - connect);
    const between = (from: number, to: number) => ({
      left: this.#percent(from),
      width: this.#percent(to) - this.#percent(from),
    });
    const labelBefore = this.#percent(end) > 82;
    return {
      name: fileName(url),
      color: RESOURCE_COLOR[type],
      queued: between(start, connecting),
      connecting: between(connecting, sent),
      waiting: between(sent, firstByte),
      downloading: between(firstByte, end),
      label: formatDuration(end - start),
      labelLeft: labelBefore ? undefined : this.#percent(end),
      labelRight: labelBefore ? 100 - this.#percent(start) : undefined,
    };
  }
}
