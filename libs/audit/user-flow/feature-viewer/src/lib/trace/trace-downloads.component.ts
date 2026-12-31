import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { MatButtonToggle, MatButtonToggleGroup } from '@angular/material/button-toggle';

import { formatBytes, hostName, RESOURCE_COLOR, RESOURCE_LABEL } from './trace-format';
import type { TraceRequest } from './trace-report';

const LARGEST_HOSTS = 10;

/** What the page downloaded, largest first. */
@Component({
  selector: 'viewer-trace-downloads',
  imports: [MatButtonToggle, MatButtonToggleGroup],
  template: `
    <div class="header">
      <h3>Downloads</h3>
      <mat-button-toggle-group
        aria-label="Group downloads"
        hideSingleSelectionIndicator
        [value]="groupBy()"
        (change)="groupBy.set($event.value)"
      >
        <mat-button-toggle value="type">By type</mat-button-toggle>
        <mat-button-toggle value="host">By host</mat-button-toggle>
      </mat-button-toggle-group>
    </div>
    <dl>
      @for (group of groups(); track group.name) {
        <dt [title]="group.name">{{ group.name }}</dt>
        <dd>
          <span class="track"><i [style.width.%]="group.width" [style.background]="group.color"></i></span>
          <span class="count">{{ group.count }}</span>
          <span class="size">{{ group.size }}</span>
        </dd>
      }
    </dl>
  `,
  styles: `
    :host {
      display: block;
    }
    .header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: var(--ui-space-2);
      margin-bottom: var(--ui-space-3);
    }
    h3 {
      margin: 0;
      font: var(--mat-sys-title-medium);
    }
    dl {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
      gap: var(--ui-space-2) var(--ui-space-3);
      margin: 0;
      font: var(--mat-sys-body-medium);
    }
    dt {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    dd {
      display: grid;
      grid-template-columns: minmax(0, 1fr) var(--ui-space-8) var(--ui-space-16);
      align-items: center;
      margin: 0;
      font-variant-numeric: tabular-nums;
      text-align: end;
    }
    .track i {
      display: block;
      min-width: 2px;
      height: var(--ui-space-2);
    }
    .count {
      color: var(--mat-sys-on-surface-variant);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TraceDownloadsComponent {
  readonly requests = input.required<ReadonlyArray<TraceRequest>>();
  protected readonly groupBy = signal<'type' | 'host'>('type');

  protected readonly groups = computed(() => {
    const byType = this.groupBy() === 'type';
    const groups = new Map<string, { color: string; count: number; bytes: number }>();
    for (const { url, type, bytes } of this.requests()) {
      const name = byType ? RESOURCE_LABEL[type] : hostName(url);
      const group = groups.get(name) ?? {
        color: byType ? RESOURCE_COLOR[type] : 'var(--mat-sys-primary)',
        count: 0,
        bytes: 0,
      };
      groups.set(name, { ...group, count: group.count + 1, bytes: group.bytes + bytes });
    }
    const largest = [...groups].sort(([, a], [, b]) => b.bytes - a.bytes).slice(0, LARGEST_HOSTS);
    return largest.map(([name, { color, count, bytes }]) => ({
      name,
      color,
      count,
      size: formatBytes(bytes),
      width: largest[0][1].bytes > 0 ? (bytes / largest[0][1].bytes) * 100 : 0,
    }));
  });
}
