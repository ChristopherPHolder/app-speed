import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { CRON_METRICS } from '@app-speed/audit/core/domain';
import { StatusChipComponent } from '@app-speed/ui/status-chip';

import type { CronAudit } from '../api/cron-audit-api.service';
import { isImprovement } from '../cron-format';

/** The metrics that left their usual range. The arrow is the direction, and the colour tells whether it is good. */
@Component({
  selector: 'ui-cron-changes',
  imports: [StatusChipComponent],
  template: `
    @for (change of changes(); track $index) {
      <ui-status-chip
        [tone]="better(change) ? 'success' : 'warning'"
        [icon]="change.direction === 'UP' ? 'trending_up' : 'trending_down'"
        [attr.title]="change.stepName"
      >
        {{ metrics[change.metric].label }} {{ better(change) ? 'better' : 'worse' }}
      </ui-status-chip>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-wrap: wrap;
      gap: var(--ui-space-2);
    }
    :host:empty {
      display: none;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CronChangesComponent {
  readonly changes = input.required<CronAudit['changes']>();
  protected readonly metrics = CRON_METRICS;

  protected better({ metric, direction }: CronAudit['changes'][number]) {
    return isImprovement(CRON_METRICS[metric].unit, direction);
  }
}
