import { Clipboard } from '@angular/cdk/clipboard';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';

import { ShareAuditDialogComponent } from './share-audit-dialog.component';

const shareUrl = '/api/audits/user-flow/run-123/share';

describe('ShareAuditDialogComponent', () => {
  const open = async ({
    token = null,
    isPublic = false,
    canShare = !isPublic,
  }: { token?: string | null; isPublic?: boolean; canShare?: boolean } = {}) => {
    const shareToken = signal(token);
    const copy = vi.fn(() => true);
    const close = vi.fn();
    const notify = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: MAT_DIALOG_DATA, useValue: { auditId: 'run-123', isPublic, canShare, shareToken } },
        { provide: MatDialogRef, useValue: { close } },
        { provide: Clipboard, useValue: { copy } },
        { provide: MatSnackBar, useValue: { open: notify } },
      ],
    });
    const fixture = TestBed.createComponent(ShareAuditDialogComponent);
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    const button = (label: string) =>
      [...root.querySelectorAll('button')].find((item) => item.textContent?.includes(label));
    return {
      button,
      close,
      copy,
      fixture,
      http: TestBed.inject(HttpTestingController),
      link: () => root.querySelector('input')?.value,
      notify,
      root,
      shareToken,
    };
  };

  it('creates a link only when asked, then copies it', async () => {
    const { button, close, copy, fixture, http, link, notify, root, shareToken } = await open();
    http.expectNone(shareUrl);
    expect(root.textContent).toContain('Only project members');
    expect(link()).toBeUndefined();

    button('Create link')?.click();
    const request = http.expectOne(shareUrl);
    expect(request.request.method).toBe('PUT');
    request.flush({ shareToken: 'token-1' });
    await fixture.whenStable();
    expect(shareToken()).toBe('token-1');
    expect(root.textContent).toContain('Anyone with the link');
    expect(link()).toBe(`${location.origin}/shared/user-flow/run-123?share=token-1`);

    button('Copy link')?.click();
    expect(copy).toHaveBeenCalledWith(link());
    expect(close).toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith('Link copied', undefined, expect.anything());
  });

  it('stops sharing and says so when that fails', async () => {
    const { button, fixture, http, link, root, shareToken } = await open({ token: 'token-1' });
    button('Stop sharing')?.click();
    http.expectOne(shareUrl).flush(null, { status: 503, statusText: 'Unavailable' });
    await fixture.whenStable();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('still shared');
    expect(shareToken()).toBe('token-1');

    button('Stop sharing')?.click();
    const request = http.expectOne(shareUrl);
    expect(request.request.method).toBe('DELETE');
    request.flush(null);
    await fixture.whenStable();
    expect(shareToken()).toBeNull();
    expect(link()).toBeUndefined();
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it('offers the URL of a public audit, which has no sharing to stop', async () => {
    const { button, link } = await open({ isPublic: true });
    expect(link()).toBe(`${location.origin}/audits/user-flow/run-123`);
    expect(button('Stop sharing')).toBeUndefined();
    expect(button('Create link')).toBeUndefined();
  });

  it('lets a member who cannot end the link copy it', async () => {
    const { button, copy, link } = await open({ token: 'token-1', canShare: false });
    expect(button('Stop sharing')).toBeUndefined();
    button('Copy link')?.click();
    expect(copy).toHaveBeenCalledWith(link());
  });

  it('leaves the link selectable when the browser refuses to copy', async () => {
    const { button, close, copy, fixture, root } = await open({ token: 'token-1' });
    copy.mockReturnValue(false);
    button('Copy link')?.click();
    await fixture.whenStable();
    expect(close).not.toHaveBeenCalled();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('could not be copied');
  });
});
