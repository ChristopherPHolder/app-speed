import { type HttpInterceptorFn, HttpResponse, provideHttpClient, withInterceptors } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, input, type OnInit } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { provideRouter } from '@angular/router';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { NEVER, of } from 'rxjs';

import type { CronAudit, CronSeries } from './api/cron-audit-api.service';
import { CronAuditDialogComponent, type CronAuditDialogData } from './components/cron-audit-dialog.component';
import { CronAuditListPageComponent } from './cron-audit-list-page.component';
import { CronAuditPageComponent } from './cron-audit-page.component';
import { check, cronAudit, cronAudits, detailOf, NOW, pausedCronAudit, series } from './testing/cron-audit.fixtures';

interface Server {
  readonly list?: ReadonlyArray<CronAudit>;
  readonly audit?: CronAudit;
  readonly series?: CronSeries;
  readonly steps?: boolean;
}

/** Answers like the API. The examples take place at a fixed time, which is moved to now. */
const serve = ({ list = cronAudits, audit = cronAudit, series: values = series, steps = true }: Server = {}) => {
  const shift = Date.now() - NOW;
  const move = (body: unknown): unknown =>
    JSON.parse(JSON.stringify(body), (_key, value: unknown) =>
      typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value)
        ? new Date(Date.parse(value) + shift).toISOString()
        : value,
    );
  const api: HttpInterceptorFn = ({ url, method }) => {
    if (method !== 'GET') return NEVER;
    const detail = steps ? detailOf(audit) : { ...detailOf(audit), steps: [] };
    const last = audit.lastCheck;
    const items = [...(last ? [last] : []), ...Array.from({ length: steps ? 6 : 0 }, (_, index) => check(index + 4))];
    const body = url.includes('/series?')
      ? values
      : url.endsWith('/checks')
        ? { items, nextCursor: steps ? 'more' : null }
        : url.endsWith('/cron')
          ? list
          : detail;
    return of(new HttpResponse({ body: move(body) }));
  };
  return applicationConfig({
    providers: [provideRouter([{ path: '**', children: [] }]), provideHttpClient(withInterceptors([api]))],
  });
};

@Component({
  selector: 'lib-docs-cron-audit-dialog',
  template: '',
  styles: ':host { display: block; min-height: 560px; }',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class CronAuditDialogStoryComponent implements OnInit {
  readonly data = input.required<CronAuditDialogData>();
  private readonly dialog = inject(MatDialog);

  ngOnInit(): void {
    this.dialog.open(CronAuditDialogComponent, { width: '440px', data: this.data() });
  }
}

const meta: Meta = {
  title: 'Patterns/Cron Audits',
  // Each page fills the window, so they cannot share one docs page.
  parameters: { docs: { story: { inline: false, height: '900px' } } },
};

export default meta;

const auditRoute = ({ kind, auditId }: { kind: string; auditId: string }) => ['/audits', kind, auditId];
const page = (server?: Server): StoryObj => ({
  decorators: [serve(server)],
  render: () => ({
    moduleMetadata: { imports: [CronAuditPageComponent] },
    props: { auditRoute },
    template: `<lib-cron-audit-page id="${cronAudit.cronAuditId}" [auditRoute]="auditRoute" />`,
  }),
});
const listPage = (server?: Server): StoryObj => ({
  decorators: [serve(server)],
  render: () => ({
    moduleMetadata: { imports: [CronAuditListPageComponent] },
    template: '<lib-cron-audit-list-page />',
  }),
});
const dialog = (data: CronAuditDialogData, server?: Server): StoryObj => ({
  decorators: [serve(server)],
  render: () => ({
    moduleMetadata: { imports: [CronAuditDialogStoryComponent] },
    props: { data },
    template: '<lib-docs-cron-audit-dialog [data]="data" />',
  }),
});

export const List = listPage();

export const EmptyList = listPage({ list: [] });

/** The median of each check, with what changed first. */
export const Detail = page();

/** It stopped by itself. The message says why and leads to the failed run. */
export const PausedAfterFailures = page({ audit: pausedCronAudit });

/** There is nothing to chart until the first check has finished. */
export const FirstCheck = page({
  audit: { ...cronAudit, lastCheck: check(0, 'RUNNING'), changes: [] },
  steps: false,
});

/** Everyone in the project can read it. Only its creator and workspace admins can change it. */
export const ReadOnly = page({ audit: { ...cronAudit, canManage: false } });

export const Repeat = dialog({ auditId: 'audit' }, { list: [] });

/** With a Cron Audit in the project, the audit can also take the place of its journey. */
export const RepeatOrReplace = dialog({ auditId: 'audit' });

export const Settings = dialog({
  cronAuditId: 'cron-audit',
  settings: { intervalHours: 12, samples: 5, pauseAfterFailures: 3 },
});
