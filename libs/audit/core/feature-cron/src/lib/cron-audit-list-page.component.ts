import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatProgressBar } from '@angular/material/progress-bar';
import { RouterLink } from '@angular/router';
import { onAgentChange } from '@app-speed/audit/core/portal-ui';
import { EmptyStateActionsDirective, EmptyStateComponent } from '@app-speed/ui/empty-state';
import { MessageActionsDirective, MessageComponent } from '@app-speed/ui/message';
import { PageComponent } from '@app-speed/ui/page';
import { PageHeaderComponent } from '@app-speed/ui/page-header';
import { StatusChipComponent } from '@app-speed/ui/status-chip';

import { cronAuditsResource, latestOf } from './api/cron-audit-api.service';
import { CronChangesComponent } from './components/cron-changes.component';
import { checkStatusOf, runsLabel, settingsLabel, stateOf } from './cron-format';
import { isCheckExpected, whileOpen } from './while-open';

@Component({
  selector: 'lib-cron-audit-list-page',
  imports: [
    CronChangesComponent,
    DatePipe,
    EmptyStateActionsDirective,
    EmptyStateComponent,
    MatButton,
    MatProgressBar,
    MessageActionsDirective,
    MessageComponent,
    PageComponent,
    PageHeaderComponent,
    RouterLink,
    StatusChipComponent,
  ],
  template: `
    <ui-page>
      <ui-page-header heading="Cron Audits" />
      @if (resource.error()) {
        <ui-message tone="error">
          Cron Audits could not be loaded.
          <button uiMessageActions matButton type="button" (click)="resource.reload()">Try again</button>
        </ui-message>
      }
      @if (cronAudits(); as cronAudits) {
        @if (cronAudits.length) {
          <ul>
            @for (cronAudit of cronAudits; track cronAudit.cronAuditId) {
              @let state = stateOf(cronAudit, now());
              <li>
                <div class="identity">
                  <a class="ui-focus-ring" [routerLink]="[cronAudit.cronAuditId]" queryParamsHandling="preserve">{{
                    cronAudit.title
                  }}</a>
                  <span class="settings">{{ settingsLabel(cronAudit) }}</span>
                </div>
                <ui-cron-changes [changes]="cronAudit.changes" />
                <div class="state">
                  <ui-status-chip [tone]="state.tone" [icon]="state.icon" [busy]="state.busy">{{
                    state.label
                  }}</ui-status-chip>
                  @if (cronAudit.lastCheck; as check) {
                    <span class="settings">
                      {{ checkStatusOf(check).label }} {{ check.dueAt | date: 'MMM d, HH:mm' }} · {{ runsLabel(check) }}
                    </span>
                  }
                </div>
              </li>
            }
          </ul>
        } @else {
          <ui-empty-state class="panel" heading="No Cron Audits yet" icon="autorenew">
            Open an audit that succeeded and choose Repeat.
            <a uiEmptyStateActions matButton="filled" routerLink="/audits/history" queryParamsHandling="preserve"
              >Choose an audit</a
            >
          </ui-empty-state>
        }
      } @else if (resource.isLoading()) {
        <mat-progress-bar mode="indeterminate" aria-label="Loading Cron Audits" />
      }
    </ui-page>
  `,
  styles: `
    ul,
    .panel {
      margin: 0;
      padding: 0;
      border: 1px solid var(--mat-sys-outline-variant);
      border-radius: var(--mat-sys-corner-medium);
      background: var(--mat-sys-surface-container-lowest);
      list-style: none;
    }
    .panel {
      padding: var(--ui-space-12) var(--ui-space-6);
    }
    li {
      position: relative;
      display: grid;
      padding: var(--ui-space-4);
      gap: var(--ui-space-3) var(--ui-space-6);
    }
    li + li {
      border-top: 1px solid var(--mat-sys-outline-variant);
    }
    li:hover {
      background: color-mix(
        in srgb,
        var(--mat-sys-on-surface) calc(var(--mat-sys-hover-state-layer-opacity) * 100%),
        transparent
      );
    }
    .identity,
    .state {
      display: grid;
      gap: var(--ui-space-1);
      justify-items: start;
    }
    a:not([matButton]) {
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-title-medium);
      text-decoration: none;
      overflow-wrap: anywhere;
    }
    /* The whole row opens the Cron Audit. */
    a:not([matButton])::after {
      content: '';
      position: absolute;
      inset: 0;
    }
    .settings {
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-body-small);
    }
    @media (width >= 840px) {
      li {
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 240px;
        align-items: center;
      }
      .state {
        grid-column: 3;
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CronAuditListPageComponent {
  protected readonly resource = cronAuditsResource();
  protected readonly cronAudits = latestOf(this.resource);
  protected readonly now = whileOpen((now) => {
    if (this.cronAudits()?.some((cronAudit) => isCheckExpected(cronAudit, now))) this.resource.reload();
  });
  protected readonly checkStatusOf = checkStatusOf;
  protected readonly runsLabel = runsLabel;
  protected readonly settingsLabel = settingsLabel;
  protected readonly stateOf = stateOf;

  constructor() {
    onAgentChange(() => this.resource.reload());
  }
}
