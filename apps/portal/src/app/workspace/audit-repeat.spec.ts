import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { BehaviorSubject } from 'rxjs';
import { AuditProgressService } from '@app-speed/audit/user-flow/portal-data-access';
import { shellRoutes } from '../shell/shell.routes';
import { PortalAuthService } from '../auth/portal-auth.service';
import { auditScopeInterceptor } from './audit-scope';
import { WorkspaceState } from './workspace-state.service';

const lighthouse = [
  { type: 'customStep', step: 'startNavigation' },
  { type: 'navigate', url: 'https://example.com/' },
  { type: 'customStep', step: 'endNavigation' },
];
const trace = [
  { type: 'customStep', step: 'startTrace' },
  { type: 'navigate', url: 'https://example.com/' },
  { type: 'customStep', step: 'stopTrace' },
];

const open = async (query: string, stage: string, steps: ReadonlyArray<object>) => {
  TestBed.configureTestingModule({
    providers: [
      provideRouter(shellRoutes[0].children ?? [], withComponentInputBinding()),
      provideHttpClient(withInterceptors([auditScopeInterceptor])),
      provideHttpClientTesting(),
      { provide: PortalAuthService, useValue: { hasSession: async () => true, sessionToken: async () => 'token' } },
      {
        provide: WorkspaceState,
        useValue: {
          overview: signal({ workspaces: [{ id: 'workspace-a', projects: [{ id: 'project-a' }] }] }),
          selectWorkspace: vi.fn(),
          selectProject: vi.fn(),
          selectPublicView: vi.fn(),
        },
      },
      {
        provide: AuditProgressService,
        useValue: {
          stageName$: new BehaviorSubject(stage),
          queuePosition$: new BehaviorSubject(0),
          watchAudit: vi.fn(),
        },
      },
    ],
  });
  const harness = await RouterTestingHarness.create(`/audits/user-flow/run-123${query}`);
  await harness.fixture.whenStable();
  const http = TestBed.inject(HttpTestingController);
  http
    .expectOne('/api/audits/user-flow/run-123')
    .flush({ audit: { title: 'Checkout', device: 'mobile', timeout: 30000, steps } });
  harness.detectChanges();
  return { harness, http };
};

const button = (root: ParentNode, label: string) =>
  Array.from(root.querySelectorAll('button')).find(({ textContent }) => textContent?.includes(label));

describe('repeating an audit', () => {
  it.each([
    ['a finished project audit', '?projectId=project-a', 'done', lighthouse, true],
    ['a running audit', '?projectId=project-a', 'running', lighthouse, false],
    ['a failed audit', '?projectId=project-a', 'failed', lighthouse, false],
    ['a trace', '?projectId=project-a', 'done', trace, false],
    ['a public audit', '', 'done', lighthouse, false],
  ] as const)('is offered for %s: %s', async (_name, query, stage, steps, offered) => {
    const { harness } = await open(query, stage, steps);
    expect(button(harness.fixture.nativeElement, 'Repeat') !== undefined).toBe(offered);
  });

  it('creates a Cron Audit from the audit and opens it', async () => {
    const { harness, http } = await open('?projectId=project-a', 'done', lighthouse);
    button(harness.fixture.nativeElement, 'Repeat')?.click();
    const dialog = await vi.waitFor(() => {
      const element = document.querySelector('mat-dialog-container');
      if (!element) throw new Error('The dialog is not open yet.');
      return element;
    });
    (await vi.waitFor(() => http.expectOne('/api/audits/cron'))).flush([]);
    await harness.fixture.whenStable();
    button(dialog, 'Start')?.click();
    const create = await vi.waitFor(() => http.expectOne({ method: 'POST', url: '/api/audits/cron' }));
    expect(create.request.headers.get('x-project-id')).toBe('project-a');
    expect(create.request.body).toEqual({ auditId: 'run-123', intervalHours: 6, samples: 3, pauseAfterFailures: 3 });
    create.flush({ cronAuditId: 'cron-1' });
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/audits/cron/cron-1?projectId=project-a'));
  });
});
