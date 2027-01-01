import { Routes } from '@angular/router';
import { provideAuditBuilderIcons } from '@app-speed/audit/core/portal-ui/icons';

import { SharedAuditPageComponent } from './page/shared-audit-page.component';

/** Opened by share links. */
export const sharedUserFlowAuditRoutes: Routes = [
  {
    path: ':id',
    component: SharedAuditPageComponent,
    providers: [provideAuditBuilderIcons()],
    title: 'Shared audit | App Speed',
  },
];
