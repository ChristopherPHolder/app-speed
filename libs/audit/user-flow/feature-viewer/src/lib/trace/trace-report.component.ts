import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { StatusBadgeComponent } from '@app-speed/ui/status-badge';

import { TraceDownloadsComponent } from './trace-downloads.component';
import { formatBytes, formatDuration } from './trace-format';
import { TraceMainThreadComponent } from './trace-main-thread.component';
import type { TraceReport } from './trace-report';
import { TraceWaterfallComponent } from './trace-waterfall.component';

/** An analysed trace: its metrics, the network and the main thread. */
@Component({
  selector: 'viewer-trace-report',
  imports: [StatusBadgeComponent, TraceDownloadsComponent, TraceMainThreadComponent, TraceWaterfallComponent],
  template: `
    <dl>
      @for (metric of metrics(); track metric.name) {
        <div>
          <dt>{{ metric.name }}</dt>
          <dd>
            {{ metric.value }}
            @if (metric.status; as status) {
              <ui-status-badge [status]="status" />
            }
          </dd>
        </div>
      }
    </dl>
    @if (report().requests.length > 0) {
      <viewer-trace-waterfall class="card" [report]="report()" />
    }
    @if (report().frames.length > 0) {
      <viewer-trace-main-thread class="card" [report]="report()" />
    }
    @if (report().requests.length > 0) {
      <viewer-trace-downloads class="card" [requests]="report().requests" />
    }
  `,
  styles: `
    :host {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: var(--ui-space-4);
    }
    dl {
      display: flex;
      flex-wrap: wrap;
      gap: 1px;
      margin: 0;
      overflow: hidden;
      border: 1px solid var(--mat-sys-outline-variant);
      border-radius: var(--mat-sys-corner-medium);
      background: var(--mat-sys-outline-variant);
    }
    dl div {
      flex: 1 1 104px;
      padding: var(--ui-space-3);
      background: var(--mat-sys-surface);
    }
    dt {
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-body-small);
      white-space: nowrap;
    }
    dd {
      display: flex;
      align-items: center;
      gap: var(--ui-space-2);
      margin: 0;
      font: var(--mat-sys-title-large);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    ui-status-badge {
      font: var(--mat-sys-body-medium);
    }
    .card {
      padding: var(--ui-space-4);
      border: 1px solid var(--mat-sys-outline-variant);
      border-radius: var(--mat-sys-corner-medium);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TraceReportComponent {
  readonly report = input.required<TraceReport>();

  protected readonly metrics = computed(() => {
    const { metrics, requests } = this.report();
    const transferred = requests.reduce((bytes, request) => bytes + request.bytes, 0);
    return [
      ...metrics.map(({ name, value, status }) => ({
        name,
        value: name === 'CLS' ? value.toFixed(2) : formatDuration(value),
        status,
      })),
      ...(requests.length > 0 ? [{ name: 'Transferred', value: formatBytes(transferred), status: undefined }] : []),
    ];
  });
}
