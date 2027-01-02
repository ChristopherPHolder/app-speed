import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import type { Type } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { provideRouter, Router } from '@angular/router';
import { announceAgentChange } from '@app-speed/audit/core/portal-ui';
import { of } from 'rxjs';

import type { CronAudit } from './api/cron-audit-api.service';
import { CronAuditListPageComponent } from './cron-audit-list-page.component';
import { CronAuditPageComponent } from './cron-audit-page.component';
import { check, cronAudit, cronAudits, detailOf, NOW, pausedCronAudit, series } from './testing/cron-audit.fixtures';

const url = `/api/audits/cron/${cronAudit.cronAuditId}`;

describe('Cron Audit pages', () => {
  let http: HttpTestingController;
  const dialog = { open: vi.fn() };
  const snackBar = { open: vi.fn() };

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      },
    );
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: MatDialog, useValue: dialog },
        { provide: MatSnackBar, useValue: snackBar },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => {
    http.verify();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  const open = <T>(component: Type<T>, inputs: Record<string, unknown> = {}) => {
    const fixture = TestBed.createComponent(component);
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    return fixture;
  };
  const settle = async (fixture: ComponentFixture<unknown>) => {
    // Resources publish their value in a microtask.
    for (let round = 0; round < 3; round++) {
      await Promise.resolve();
      fixture.detectChanges();
    }
  };
  const text = (fixture: ComponentFixture<unknown>) =>
    String((fixture.nativeElement as HTMLElement).textContent).replace(/\s+/g, ' ');
  const button = (fixture: ComponentFixture<unknown>, label: string) =>
    [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('button, a')].find((element) =>
      element.textContent?.includes(label),
    ) ?? expect.fail(`There is no "${label}".`);

  describe('list', () => {
    it('shows what each one does and what changed', async () => {
      const fixture = open(CronAuditListPageComponent);
      http.expectOne('/api/audits/cron').flush(cronAudits);
      await settle(fixture);
      expect(text(fixture)).toContain('Every 6 hours · 3 runs per check');
      expect(text(fixture)).toContain('INP worse');
      expect(text(fixture)).toContain('Performance better');
      expect(text(fixture)).toContain('Paused after failures');
    });

    it('leads to an audit when there are none, and offers to try again after an error', async () => {
      const fixture = open(CronAuditListPageComponent);
      http.expectOne('/api/audits/cron').flush(null, { status: 503, statusText: 'Unavailable' });
      await settle(fixture);
      button(fixture, 'Try again').click();
      fixture.detectChanges();
      http.expectOne('/api/audits/cron').flush([]);
      await settle(fixture);
      expect(button(fixture, 'Choose an audit').getAttribute('href')).toBe('/audits/history');
    });

    it('refreshes only while a check is expected, and when an agent changed something', async () => {
      const fixture = open(CronAuditListPageComponent);
      http.expectOne('/api/audits/cron').flush([cronAudit]);
      await settle(fixture);
      vi.advanceTimersByTime(10_000);
      fixture.detectChanges();
      http.expectNone('/api/audits/cron');
      announceAgentChange(document);
      fixture.detectChanges();
      http.expectOne('/api/audits/cron').flush([{ ...cronAudit, lastCheck: check(0, 'RUNNING') }]);
      await settle(fixture);
      vi.advanceTimersByTime(10_000);
      fixture.detectChanges();
      http.expectOne('/api/audits/cron').flush([cronAudit]);
    });
  });

  describe('detail', () => {
    const auditRoute = ({ kind, auditId }: { kind: string; auditId: string }) => ['/audits', kind, auditId];
    const openDetail = async (audit: CronAudit = cronAudit, hasSteps = true) => {
      const fixture = open(CronAuditPageComponent, { id: cronAudit.cronAuditId, auditRoute });
      http.expectOne(url).flush({ ...detailOf(audit), ...(hasSteps ? {} : { steps: [] }) });
      await settle(fixture);
      http.expectOne(`${url}/checks`).flush({ items: [check(0), check(3, 'FAILURE')], nextCursor: 'older' });
      if (hasSteps) http.expectOne((request) => request.url === `${url}/series`).flush(series);
      await settle(fixture);
      return fixture;
    };

    it('starts with the step and the metric that changed', async () => {
      const fixture = open(CronAuditPageComponent, { id: cronAudit.cronAuditId, auditRoute });
      http.expectOne(url).flush(detailOf(cronAudit));
      await settle(fixture);
      const request = http.expectOne((candidate) => candidate.url === `${url}/series`);
      expect(request.request.params.toString()).toBe('step=1&days=30');
      request.flush(series);
      http.expectOne(`${url}/checks`).flush({ items: [], nextCursor: null });
      await settle(fixture);
      const pressed = (fixture.nativeElement as HTMLElement).querySelector('.tile[aria-pressed="true"]');
      expect(pressed?.textContent?.replace(/\s+/g, ' ')).toMatch(/INP ?188 ms.*Worse/);
      expect(text(fixture)).toContain('Performance71usual 67 – 75');
    });

    it('opens the report behind the selected value, and none for a failed check', async () => {
      const fixture = await openDetail();
      expect(button(fixture, 'Open report').getAttribute('href')).toBe(
        `/audits/user-flow/${series.points.at(-1)?.representativeAuditId}`,
      );
      const plot = (fixture.nativeElement as HTMLElement).querySelector('[role="slider"]');
      for (let step = 0; step < 13; step++) plot?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
      fixture.detectChanges();
      const selected = (fixture.nativeElement as HTMLElement).querySelector('.selected');
      expect(selected?.textContent).toContain('Failed check');
      expect(selected?.querySelector('a')).toBeNull();
    });

    it('keeps the chart while another period loads', async () => {
      const fixture = await openDetail();
      button(fixture, '90 days').click();
      fixture.detectChanges();
      const request = http.expectOne((candidate) => candidate.url === `${url}/series`);
      expect(request.request.params.get('days')).toBe('90');
      await settle(fixture);
      expect((fixture.nativeElement as HTMLElement).querySelector('.chart.loading')).not.toBeNull();
      request.flush(series);
    });

    it('explains why it paused itself and resumes', async () => {
      const fixture = await openDetail(pausedCronAudit);
      expect(text(fixture)).toContain('Paused after 3 failed checks in a row');
      expect(text(fixture)).toContain('no element matches');
      expect(button(fixture, 'Open failed run').getAttribute('href')).toBe(
        `/audits/user-flow/${pausedCronAudit.lastCheck?.runs[0].auditId}`,
      );
      button(fixture, 'Resume').click();
      http.expectOne({ method: 'POST', url: `${url}/resume` }).flush(null);
      fixture.detectChanges();
      http.expectOne(url).flush(detailOf(cronAudit));
      await settle(fixture);
      http.expectOne(`${url}/checks`).flush({ items: [], nextCursor: null });
      http.expectOne((request) => request.url === `${url}/series`).flush(series);
      await settle(fixture);
      expect(text(fixture)).toContain('Active');
    });

    it('shows the reason when the server refuses', async () => {
      const fixture = await openDetail(pausedCronAudit);
      button(fixture, 'Resume').click();
      const message = 'This project already has 10 active Cron Audits. Pause or delete one first.';
      http.expectOne(`${url}/resume`).flush({ message }, { status: 409, statusText: 'Conflict' });
      expect(snackBar.open).toHaveBeenCalledWith(message, undefined, expect.anything());
    });

    it('offers no changes to those who cannot make them', async () => {
      const fixture = await openDetail({ ...cronAudit, canManage: false });
      expect(text(fixture)).not.toContain('Pause');
      expect((fixture.nativeElement as HTMLElement).querySelector('[aria-label="More actions"]')).toBeNull();
    });

    it('has no chart before the first check, and loads older checks', async () => {
      const fixture = await openDetail({ ...cronAudit, lastCheck: check(0, 'RUNNING'), changes: [] }, false);
      expect(text(fixture)).toContain('The first check is on its way');
      expect(text(fixture)).toContain('1 of 3 runs done');
      button(fixture, 'Show more').click();
      http.expectOne(`${url}/checks?cursor=older`).flush({ items: [check(7)], nextCursor: null });
      fixture.detectChanges();
      expect((fixture.nativeElement as HTMLElement).querySelectorAll('.panel li')).toHaveLength(3);
      expect(text(fixture)).not.toContain('Show more');
    });

    it('deletes only after confirmation', async () => {
      const fixture = await openDetail();
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      dialog.open.mockReturnValueOnce({ afterClosed: () => of(undefined) });
      fixture.componentInstance['delete'](detailOf(cronAudit));
      http.expectNone({ method: 'DELETE' });
      dialog.open.mockReturnValueOnce({ afterClosed: () => of(true) });
      fixture.componentInstance['delete'](detailOf(cronAudit));
      http.expectOne({ method: 'DELETE', url }).flush(null);
      expect(navigate).toHaveBeenCalledWith(['/audits/cron'], { queryParamsHandling: 'preserve' });
    });

    it('says when it cannot be opened', async () => {
      const fixture = open(CronAuditPageComponent, { id: cronAudit.cronAuditId, auditRoute });
      http.expectOne(url).flush(null, { status: 404, statusText: 'Not Found' });
      await settle(fixture);
      expect(text(fixture)).toContain('Cron Audit not available');
    });
  });
});
