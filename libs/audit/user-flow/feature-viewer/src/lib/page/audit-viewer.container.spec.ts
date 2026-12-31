import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { ActivatedRoute, Router } from '@angular/router';
import { By } from '@angular/platform-browser';
import type { FlowResult } from 'lighthouse';
import { BehaviorSubject } from 'rxjs';
import { AuditViewerContainer } from './audit-viewer.container';
import { LighthouseResultComponent } from './lighthouse-result.component';

@Component({
  standalone: true,
  imports: [AuditViewerContainer],
  template: ` <viewer-container [auditId]="auditId()" /> `,
})
class TestHostComponent {
  readonly auditId = signal('run-123');
}

const successfulResult = {
  steps: [
    {
      name: 'Home page',
      lhr: {
        gatherMode: 'navigation',
        configSettings: {},
        fullPageScreenshot: null,
        categoryGroups: {},
        categories: {
          performance: {
            title: 'Performance',
            score: 0.92,
            auditRefs: [],
          },
        },
        audits: {},
      },
    },
  ],
} as unknown as FlowResult;

describe('AuditViewerContainer', () => {
  let fixture: ComponentFixture<TestHostComponent>;
  let http: HttpTestingController;
  let fragment$: BehaviorSubject<string | null>;
  let navigate: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    fragment$ = new BehaviorSubject<string | null>(null);
    navigate = vi.fn();

    await TestBed.configureTestingModule({
      imports: [TestHostComponent],
      providers: [
        provideNoopAnimations(),
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: ActivatedRoute,
          useValue: { fragment: fragment$.asObservable() },
        },
        {
          provide: Router,
          useValue: { navigate },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(TestHostComponent);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
  });

  it('shows a loading indicator until the audit result is rendered', async () => {
    await fixture.whenStable();

    const request = http.expectOne('/api/audits/user-flow/run-123/result');
    expect(request.request.method).toBe('GET');
    expect(fixture.nativeElement.textContent).toContain('Loading audit results...');
    expect(fixture.nativeElement.querySelector('[data-testid="audit-results-loading"]')?.getAttribute('role')).toBe(
      'status',
    );

    request.flush({ status: 'SUCCESS', result: successfulResult });
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector('[data-testid="audit-results-loading"]')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Home page');
  });

  it('highlights a failed step and keeps completed measurements visible', async () => {
    await fixture.whenStable();
    http.expectOne('/api/audits/user-flow/run-123/result').flush({
      status: 'FAILURE',
      error: {
        name: 'ReplayExecutionError',
        message: 'Replay step timed out.',
        partialResult: successfulResult,
        diagnostics: {
          stepIndex: 1,
          stepOrdinal: 2,
          lastSuccessfulStepIndex: 0,
          evidence: 'Step execution log only.',
          steps: [
            { stepIndex: 0, stepType: 'navigate', status: 'completed' },
            { stepIndex: 1, stepType: 'click', status: 'failed', selectors: [['#missing']], timeoutMs: 10000 },
            { stepIndex: 2, stepType: 'change', status: 'skipped' },
          ],
        },
      },
    });
    await fixture.whenStable();
    const alert = fixture.nativeElement.querySelector('[role="alert"]');
    expect(alert.textContent).toContain('at step 2');
    expect(alert.textContent).toContain('#missing');
    expect(alert.textContent).toContain('skipped: change');
    expect(fixture.nativeElement.textContent).toContain('Home page');
    expect(fixture.nativeElement.querySelector('mat-spinner')).toBeNull();
  });

  it('shows typed results, including those completed before a failure', async () => {
    const results = [{ type: 'lighthouse', flowResult: successfulResult }];
    await fixture.whenStable();
    http.expectOne('/api/audits/user-flow/run-123/result').flush({ status: 'SUCCESS', results });
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('Home page');

    fixture.componentInstance.auditId.set('run-456');
    await fixture.whenStable();
    http.expectOne('/api/audits/user-flow/run-456/result').flush({
      status: 'FAILURE',
      error: { name: 'ReplayExecutionError', message: 'Replay step timed out.', partialResults: results },
    });
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('available below');
    expect(fixture.nativeElement.textContent).toContain('Home page');
  });

  it('shows a trace that was recorded before a failure', async () => {
    const trace = { type: 'trace', name: 'Checkout', file: 'trace-1.json.gz', sizeBytes: 3_100_000, durationMs: 6400 };
    await fixture.whenStable();
    http.expectOne('/api/audits/user-flow/run-123/result').flush({
      status: 'FAILURE',
      error: { name: 'ReplayExecutionError', message: 'Replay step timed out.', partialResults: [trace] },
    });
    await fixture.whenStable();
    http.expectOne('/api/audits/user-flow/run-123/traces/trace-1.json.gz');
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('available below');
    expect(fixture.nativeElement.querySelector('viewer-trace-result').textContent).toContain('Checkout');
  });

  it('renders historical failures without partial measurements', async () => {
    await fixture.whenStable();
    http.expectOne('/api/audits/user-flow/run-123/result').flush({
      status: 'FAILURE',
      error: { name: 'Error', message: 'Navigation failed' },
    });
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('Navigation failed');
    expect(fixture.nativeElement.querySelector('mat-spinner')).toBeNull();
  });

  it('selects the step encoded in the URL fragment once results load', async () => {
    fragment$.next('step-2');
    await fixture.whenStable();

    const request = http.expectOne('/api/audits/user-flow/run-123/result');
    request.flush({
      status: 'SUCCESS',
      result: {
        steps: [
          successfulResult.steps[0],
          {
            ...successfulResult.steps[0],
            name: 'Checkout page',
          },
        ],
      },
    });
    await fixture.whenStable();

    const viewer = fixture.debugElement.query(By.directive(LighthouseResultComponent))
      .componentInstance as LighthouseResultComponent;
    expect(viewer.activeIndex()).toBe(1);
  });

  it('labels soft navigation results separately from page loads', async () => {
    await fixture.whenStable();
    http.expectOne('/api/audits/user-flow/run-123/result').flush({
      status: 'SUCCESS',
      result: {
        steps: [
          {
            ...successfulResult.steps[0],
            softNavigation: true,
          },
        ],
      },
    });
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.summary-subtitle')?.textContent).toContain('soft navigation');
  });

  it('writes the visible step to the URL fragment', async () => {
    await fixture.whenStable();

    const request = http.expectOne('/api/audits/user-flow/run-123/result');
    request.flush({
      status: 'SUCCESS',
      result: {
        steps: [
          successfulResult.steps[0],
          {
            ...successfulResult.steps[0],
            name: 'Checkout page',
          },
        ],
      },
    });
    await fixture.whenStable();

    const viewer = fixture.debugElement.query(By.directive(LighthouseResultComponent))
      .componentInstance as LighthouseResultComponent;
    viewer.activeIndex.set(1);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(navigate).toHaveBeenLastCalledWith([], {
      relativeTo: TestBed.inject(ActivatedRoute),
      fragment: 'step-2',
      queryParamsHandling: 'preserve',
      replaceUrl: true,
    });
  });
});
