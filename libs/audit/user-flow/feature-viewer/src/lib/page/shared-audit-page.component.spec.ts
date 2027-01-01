import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuditProgressService } from '@app-speed/audit/user-flow/portal-data-access';
import { BehaviorSubject } from 'rxjs';

import { SharedAuditPageComponent } from './shared-audit-page.component';

const summaryUrl = '/api/audits/user-flow/run-123/summary';

describe('SharedAuditPageComponent', () => {
  const open = async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: AuditProgressService,
          useValue: {
            stageName$: new BehaviorSubject('running'),
            queuePosition$: new BehaviorSubject(null),
            watchAudit: vi.fn(),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(SharedAuditPageComponent);
    fixture.componentRef.setInput('id', 'run-123');
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    return { fixture, root, http: TestBed.inject(HttpTestingController) };
  };
  const robots = () => document.querySelector('meta[name="robots"]')?.getAttribute('content');

  it('shows the audit without links into the project and keeps it out of search engines', async () => {
    const { fixture, root, http } = await open();
    http.expectOne(summaryUrl).flush({ title: 'Checkout', device: 'mobile' });
    await fixture.whenStable();
    expect(root.querySelector('h1')?.textContent).toContain('Checkout');
    expect(root.querySelector('ui-status-chip')?.textContent).toContain('Mobile');
    expect(root.querySelector('user-flow-audit-page')).not.toBeNull();
    expect(root.querySelector('a')).toBeNull();
    expect(robots()).toBe('noindex');
    fixture.destroy();
    expect(robots()).toBeUndefined();
  });

  it('explains a link that is no longer shared', async () => {
    const { fixture, root, http } = await open();
    http.expectOne(summaryUrl).flush({}, { status: 404, statusText: 'Not Found' });
    await fixture.whenStable();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain("This link doesn't work");
    expect(root.querySelector('user-flow-audit-page')).toBeNull();
    expect(root.querySelector('button')).toBeNull();
  });

  it('can try again when the audit could not be loaded', async () => {
    const { fixture, root, http } = await open();
    http.expectOne(summaryUrl).flush({}, { status: 503, statusText: 'Unavailable' });
    await fixture.whenStable();
    root.querySelector('button')?.click();
    await fixture.whenStable();
    http.expectOne(summaryUrl).flush({ title: 'Checkout', device: 'desktop' });
    await fixture.whenStable();
    expect(root.querySelector('ui-status-chip')?.textContent).toContain('Desktop');
  });
});
