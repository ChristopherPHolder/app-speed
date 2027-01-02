import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';

import { cronAudit } from '../testing/cron-audit.fixtures';
import { CronAuditDialogComponent, type CronAuditDialogData } from './cron-audit-dialog.component';

describe('CronAuditDialogComponent', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<CronAuditDialogComponent>;
  const close = vi.fn();
  const element = () => fixture.nativeElement as HTMLElement;
  const text = () => String(element().textContent).replace(/\s+/g, ' ');

  const open = async (data: CronAuditDialogData, existing: ReadonlyArray<unknown> = []) => {
    close.mockClear();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: MAT_DIALOG_DATA, useValue: data },
        { provide: MatDialogRef, useValue: { close } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(CronAuditDialogComponent);
    fixture.detectChanges();
    if ('auditId' in data) http.expectOne('/api/audits/cron').flush(existing);
    await settle();
  };
  const settle = async () => {
    for (let round = 0; round < 3; round++) {
      await Promise.resolve();
      fixture.detectChanges();
    }
  };
  const type = async (name: string, value: string) => {
    const input = element().querySelector<HTMLInputElement>(`[formControlName="${name}"]`) ?? expect.fail(name);
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await settle();
  };
  const toggle = async (label: string) => {
    [...element().querySelectorAll<HTMLElement>('mat-button-toggle button')]
      .find((button) => button.textContent?.trim() === label)
      ?.click();
    await settle();
  };
  const submit = () => element().querySelector('form')?.dispatchEvent(new Event('submit'));

  it('starts with the defaults and shows what they cost', async () => {
    await open({ auditId: 'audit-1' });
    expect(text()).toContain('≈ 365 runs a month');
    expect(text()).toContain('~12 hours after the first failure');
    expect(text()).not.toContain('Replace a journey');
    submit();
    const request = http.expectOne({ method: 'POST', url: '/api/audits/cron' });
    expect(request.request.body).toEqual({ auditId: 'audit-1', intervalHours: 6, samples: 3, pauseAfterFailures: 3 });
    request.flush({ cronAuditId: 'cron-1' });
    expect(close).toHaveBeenCalledWith('cron-1');
  });

  it('follows the settings, and does not save invalid ones', async () => {
    await open({ auditId: 'audit-1' });
    await type('intervalHours', '1');
    await toggle('5');
    expect(text()).toContain('≈ 3,650 runs a month');
    for (const invalid of ['', '0', '169', '1.5']) {
      await type('intervalHours', invalid);
      submit();
      expect(element().querySelector('[type="submit"]')?.getAttribute('aria-disabled')).toBe('true');
    }
    http.expectNone({ method: 'POST' });
  });

  it('replaces the journey of a Cron Audit that may be changed', async () => {
    await open({ auditId: 'audit-1' }, [cronAudit, { ...cronAudit, cronAuditId: 'foreign', canManage: false }]);
    await toggle('Replace a journey');
    submit();
    const request = http.expectOne({ method: 'PATCH', url: `/api/audits/cron/${cronAudit.cronAuditId}` });
    expect(request.request.body).toEqual({ auditId: 'audit-1' });
    request.flush(null);
    expect(close).toHaveBeenCalledWith(cronAudit.cronAuditId);
  });

  it('changes the settings and keeps the dialog open when that is refused', async () => {
    await open({ cronAuditId: 'cron-1', settings: { intervalHours: 12, samples: 1, pauseAfterFailures: 1 } });
    expect(text()).toContain('At the first failed check');
    await type('pauseAfterFailures', '2');
    submit();
    const request = http.expectOne({ method: 'PATCH', url: '/api/audits/cron/cron-1' });
    expect(request.request.body).toEqual({ settings: { intervalHours: 12, samples: 1, pauseAfterFailures: 2 } });
    request.flush(
      { message: 'Only workspace admins and the creator of this Cron Audit can change it.' },
      { status: 409, statusText: 'Conflict' },
    );
    await settle();
    expect(text()).toContain('Only workspace admins and the creator');
    expect(close).not.toHaveBeenCalled();
  });
});
