import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { StatusChipComponent } from '@app-speed/ui/status-chip';

import { formatBytes, formatDuration } from './trace-format';
import type { TraceRequest } from './trace-report';

const SHORTEST_PHASE_MS = 0.05;

/** The phases and the response of one request. */
@Component({
  selector: 'viewer-trace-request-details',
  imports: [StatusChipComponent],
  template: `
    <dl>
      @for (phase of phases(); track phase.name) {
        <dt>{{ phase.name }}</dt>
        <dd>{{ phase.duration }}</dd>
      }
    </dl>
    <div class="response">
      <p>{{ request().url }}</p>
      <div class="chips">
        @if (request().failed) {
          <ui-status-chip tone="error" icon="error">{{ request().status ?? 'Failed' }}</ui-status-chip>
        } @else if (request().status) {
          <ui-status-chip>{{ request().status }}</ui-status-chip>
        }
        @if (request().renderBlocking) {
          <ui-status-chip tone="warning" icon="block">Render-blocking</ui-status-chip>
        }
        <ui-status-chip>{{ request().cached ? 'From cache' : size() }}</ui-status-chip>
        @if (request().protocol) {
          <ui-status-chip>{{ request().protocol }}</ui-status-chip>
        }
        <ui-status-chip>{{ request().priority }} priority</ui-status-chip>
      </div>
    </div>
  `,
  styles: `
    :host {
      display: grid;
      gap: var(--ui-space-4);
      margin: var(--ui-space-1) 0 var(--ui-space-2);
      padding: var(--ui-space-4);
      border-radius: var(--mat-sys-corner-medium);
      background: var(--mat-sys-surface-container-low);
      font: var(--mat-sys-body-medium);
    }
    dl {
      display: grid;
      grid-template-columns: auto auto;
      gap: var(--ui-space-1) var(--ui-space-5);
      margin: 0;
      justify-content: start;
      align-content: start;
    }
    dt {
      color: var(--mat-sys-on-surface-variant);
    }
    dd {
      margin: 0;
      font-variant-numeric: tabular-nums;
      text-align: end;
    }
    p {
      margin: 0 0 var(--ui-space-3);
      overflow-wrap: anywhere;
    }
    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: var(--ui-space-2);
    }
    @media (width >= 600px) {
      :host {
        grid-template-columns: auto minmax(0, 1fr);
        gap: var(--ui-space-8);
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TraceRequestDetailsComponent {
  readonly request = input.required<TraceRequest>();

  protected readonly size = computed(() => formatBytes(this.request().bytes));
  protected readonly phases = computed(() => {
    const { start, sent, firstByte, end, dns, connect, tls } = this.request();
    return [
      { name: 'Queued', ms: sent - start - dns - connect },
      { name: 'DNS', ms: dns },
      { name: 'Connect', ms: connect - tls },
      { name: 'TLS', ms: tls },
      { name: 'Wait', ms: firstByte - sent },
      { name: 'Download', ms: end - firstByte },
    ]
      .filter(({ ms }) => ms >= SHORTEST_PHASE_MS)
      .map(({ name, ms }) => ({ name, duration: formatDuration(ms) }));
  });
}
