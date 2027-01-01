import {
  HttpErrorResponse,
  type HttpInterceptorFn,
  HttpResponse,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import { provideRouter } from '@angular/router';
import { provideAuditBuilderIcons } from '@app-speed/audit/core/portal-ui/icons';
import { AuditProgressService } from '@app-speed/audit/user-flow/portal-data-access';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { of, throwError } from 'rxjs';

import { TraceAnalyzer } from '../trace/trace-analyzer';
import { traceReportFixture } from '../trace/trace-report.fixture';
import { SharedAuditPageComponent } from './shared-audit-page.component';

const trace = { type: 'trace', name: 'Page load', file: 'trace', sizeBytes: 3_100_000, durationMs: 6400 };

const shared: HttpInterceptorFn = ({ url }) => {
  if (url.endsWith('/summary')) return of(new HttpResponse({ body: { title: 'Checkout journey', device: 'mobile' } }));
  if (url.endsWith('/result')) return of(new HttpResponse({ body: { status: 'SUCCESS', results: [trace] } }));
  return of(new HttpResponse({ body: new Blob(['trace']) }));
};
const fail =
  (status: number): HttpInterceptorFn =>
  () =>
    throwError(() => new HttpErrorResponse({ status }));

const respond = (response: HttpInterceptorFn) =>
  applicationConfig({
    providers: [
      provideAuditBuilderIcons(),
      provideRouter([]),
      provideHttpClient(withInterceptors([response])),
      { provide: TraceAnalyzer, useValue: { analyze: () => of(traceReportFixture) } },
      {
        provide: AuditProgressService,
        useValue: { stageName$: of('done'), queuePosition$: of(null), watchAudit: () => undefined },
      },
    ],
  });

const meta: Meta<SharedAuditPageComponent> = {
  title: 'Patterns/Viewer /Shared audit page',
  component: SharedAuditPageComponent,
  args: { id: 'audit' },
};

export default meta;
type Story = StoryObj<SharedAuditPageComponent>;

export const Ready: Story = { decorators: [respond(shared)] };

/** Sharing was stopped, the project was deleted, or part of the link is missing. */
export const NoLongerShared: Story = { decorators: [respond(fail(404))] };

export const NotLoaded: Story = { decorators: [respond(fail(503))] };
