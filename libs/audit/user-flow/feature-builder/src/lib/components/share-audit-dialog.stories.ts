import { type HttpInterceptorFn, HttpResponse, provideHttpClient, withInterceptors } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, input, type OnInit, signal } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { of } from 'rxjs';

import { ShareAuditDialogComponent, type ShareAuditDialogData } from './share-audit-dialog.component';

const api: HttpInterceptorFn = ({ method }) =>
  of(
    new HttpResponse({ body: method === 'PUT' ? { shareToken: 'Zk3vQ9s1b7XwT0eR5uYc2NfLh8MdKj4GpAo6iVxWqSE' } : null }),
  );

@Component({
  selector: 'ui-docs-share-audit-dialog',
  imports: [MatButton],
  template: `<button matButton="outlined" type="button" (click)="open()">Share</button>`,
  styles: `
    :host {
      display: block;
      min-height: 400px;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class ShareAuditDialogStoryComponent implements OnInit {
  readonly shared = input(false);
  readonly isPublic = input(false);
  readonly canShare = input(true);
  private readonly dialog = inject(MatDialog);

  ngOnInit(): void {
    this.open();
  }

  protected open(): void {
    this.dialog.open<ShareAuditDialogComponent, ShareAuditDialogData>(ShareAuditDialogComponent, {
      width: '480px',
      data: {
        auditId: '4f1c9a52-6d0e-4b7f-9c39-2a8f6f1f7d10',
        isPublic: this.isPublic(),
        canShare: this.canShare(),
        shareToken: signal(this.shared() ? 'Zk3vQ9s1b7XwT0eR5uYc2NfLh8MdKj4GpAo6iVxWqSE' : null),
      },
    });
  }
}

const meta: Meta<ShareAuditDialogStoryComponent> = {
  title: 'Patterns/Share audit dialog',
  component: ShareAuditDialogStoryComponent,
  decorators: [applicationConfig({ providers: [provideHttpClient(withInterceptors([api]))] })],
  // Each story opens its dialog, so they cannot share one docs page.
  parameters: { layout: 'padded', docs: { story: { inline: false, height: '440px' } } },
};

export default meta;
type Story = StoryObj<ShareAuditDialogStoryComponent>;

/** Nothing is shared until a link is created. */
export const Private: Story = {};

export const Shared: Story = { args: { shared: true } };

/** Only workspace admins and whoever created the audit can stop sharing it. Other members can copy the link. */
export const SharedByAnotherMember: Story = { args: { shared: true, canShare: false } };

/** Everyone can already open a public audit, so there is only a link to copy. */
export const PublicAudit: Story = { args: { isPublic: true, canShare: false } };
