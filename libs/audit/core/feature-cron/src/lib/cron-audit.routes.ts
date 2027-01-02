import { Route } from '@angular/router';

import { CronAuditListPageComponent } from './cron-audit-list-page.component';
import { CronAuditPageComponent } from './cron-audit-page.component';

/** Needs `data.auditRoute`, a `CronAuditRoute` that opens the report of a run. */
export const cronAuditRoutes: Route[] = [
  { path: '', component: CronAuditListPageComponent, title: 'Cron Audits | App Speed' },
  { path: ':id', component: CronAuditPageComponent, title: 'Cron Audit | App Speed' },
];
