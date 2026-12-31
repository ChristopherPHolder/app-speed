import {
  HttpErrorResponse,
  HttpEventType,
  type HttpInterceptorFn,
  HttpResponse,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import type { TraceResult } from '@app-speed/audit/user-flow/domain';
import { provideAuditBuilderIcons } from '@app-speed/audit/core/portal-ui/icons';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { NEVER, of, throwError } from 'rxjs';

import { TraceAnalyzer, TraceTooLargeError } from './trace-analyzer';
import { traceReportFixture } from './trace-report.fixture';
import { TraceResultComponent } from './trace-result.component';

const respond = (response: HttpInterceptorFn, analyze: TraceAnalyzer['analyze'] = () => of(traceReportFixture)) =>
  applicationConfig({
    providers: [
      provideAuditBuilderIcons(),
      provideHttpClient(withInterceptors([response])),
      { provide: TraceAnalyzer, useValue: { analyze } },
    ],
  });
const withFile: HttpInterceptorFn = () => of(new HttpResponse({ body: new Blob(['trace']) }));

const trace: TraceResult = {
  type: 'trace',
  name: 'Page load',
  file: 'trace-1.json.gz',
  sizeBytes: 3_100_000,
  durationMs: 6400,
  throttling: { latencyMs: 165, downloadKbps: 8100, uploadKbps: 1350, cpuSlowdown: 4 },
};

const meta: Meta<TraceResultComponent> = {
  title: 'Patterns/Viewer /Trace result',
  component: TraceResultComponent,
  parameters: { layout: 'padded' },
  args: { auditId: 'audit', trace },
};

export default meta;
type Story = StoryObj<TraceResultComponent>;

export const Ready: Story = { decorators: [respond(withFile)] };

/** The step that failed ended the recording, or Chrome ran out of space for it. */
export const Incomplete: Story = {
  args: { trace: { ...trace, incomplete: true } },
  decorators: [respond(withFile)],
};

export const Loading: Story = { decorators: [respond(() => of({ type: HttpEventType.Sent }))] };

export const Analysing: Story = { decorators: [respond(withFile, () => NEVER)] };

export const Missing: Story = {
  decorators: [respond(() => throwError(() => new HttpErrorResponse({ status: 404 })))],
};

export const TooLarge: Story = {
  decorators: [respond(withFile, () => throwError(() => new TraceTooLargeError()))],
};
