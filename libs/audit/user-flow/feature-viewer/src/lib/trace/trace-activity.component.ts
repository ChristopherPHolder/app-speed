import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { WORK_COLOR } from './trace-format';
import { type ActivitySlice, WORK_TYPES } from './trace-report';

const HEIGHT = 100;

/** How busy the main thread was over time, stacked by the kind of work. */
@Component({
  selector: 'viewer-trace-activity',
  template: `
    <svg [attr.viewBox]="viewBox()" preserveAspectRatio="none" role="img" aria-label="Main thread activity">
      @for (layer of layers(); track layer.type) {
        <path [attr.d]="layer.path" [style.fill]="layer.color" />
      }
    </svg>
  `,
  styles: `
    :host {
      display: block;
      height: var(--ui-space-12);
      border-bottom: 1px solid var(--mat-sys-outline-variant);
    }
    svg {
      display: block;
      width: 100%;
      height: 100%;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TraceActivityComponent {
  readonly activity = input.required<ReadonlyArray<ActivitySlice>>();

  protected readonly viewBox = computed(() => `0 0 ${this.activity().length} ${HEIGHT}`);
  protected readonly layers = computed(() => {
    const activity = this.activity();
    const busiest = Math.max(...activity.map((slice) => total(slice)));
    const bottoms = activity.map(() => HEIGHT);
    return WORK_TYPES.map((type) => ({
      type,
      color: WORK_COLOR[type],
      path: activity
        .map((slice, index) => {
          const height = busiest > 0 ? (slice[type] / busiest) * HEIGHT : 0;
          if (height < 0.1) return '';
          bottoms[index] -= height;
          return `M${index + 0.1} ${bottoms[index].toFixed(2)}h.8v${height.toFixed(2)}h-.8z`;
        })
        .join(''),
    }));
  });
}

const total = (slice: ActivitySlice) => WORK_TYPES.reduce((sum, type) => sum + slice[type], 0);
