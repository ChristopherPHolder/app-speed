import { Clipboard } from '@angular/cdk/clipboard';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DOCUMENT,
  inject,
  signal,
  type WritableSignal,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogClose,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from '@angular/material/dialog';
import { MatFormField, MatLabel } from '@angular/material/form-field';
import { MatIcon } from '@angular/material/icon';
import { MatInput } from '@angular/material/input';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ApiClient } from '@app-speed/audit/user-flow/portal-data-access';
import { MessageComponent } from '@app-speed/ui/message';
import { finalize, map, type Observable } from 'rxjs';

export interface ShareAuditDialogData {
  readonly auditId: string;
  /** Public audits are open to everyone by their own URL, so there is nothing to create or stop. */
  readonly isPublic: boolean;
  /** Whether this member may create and end the link. Others can only copy one that exists. */
  readonly canShare: boolean;
  /** Updated when the audit is shared or no longer shared. */
  readonly shareToken: WritableSignal<string | null>;
}

/** Shows who can open an audit, and creates, copies and ends its share link. */
@Component({
  selector: 'ui-share-audit-dialog',
  imports: [
    MatButton,
    MatDialogActions,
    MatDialogClose,
    MatDialogContent,
    MatDialogTitle,
    MatFormField,
    MatIcon,
    MatInput,
    MatLabel,
    MessageComponent,
  ],
  template: `
    <h2 mat-dialog-title>Share audit</h2>
    <mat-dialog-content>
      <p class="access" role="status">
        <mat-icon aria-hidden="true">{{ link() ? 'public' : 'lock' }}</mat-icon>
        {{ link() ? 'Anyone with the link can view the results' : 'Only project members can open this audit' }}
      </p>
      @if (link(); as link) {
        <mat-form-field appearance="outline" subscriptSizing="dynamic">
          <mat-label>Link</mat-label>
          <input #field matInput readonly [value]="link" (focus)="field.select()" />
        </mat-form-field>
      }
      @if (error(); as error) {
        <ui-message tone="error">{{ error }}</ui-message>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      @if (data.shareToken() && data.canShare) {
        <button matButton type="button" [disabled]="saving()" (click)="stopSharing()">Stop sharing</button>
      } @else {
        <button matButton mat-dialog-close type="button">Cancel</button>
      }
      <!-- One button for both, so that focus stays on it once the link exists. -->
      <button
        matButton="filled"
        type="button"
        cdkFocusInitial
        disabledInteractive
        [disabled]="saving()"
        (click)="createOrCopyLink()"
      >
        <mat-icon>{{ link() ? 'content_copy' : 'add_link' }}</mat-icon
        >{{ link() ? 'Copy link' : 'Create link' }}
      </button>
    </mat-dialog-actions>
  `,
  styles: `
    mat-dialog-content {
      display: grid;
      gap: var(--ui-space-4);
    }
    .access {
      display: flex;
      align-items: center;
      gap: var(--ui-space-3);
      margin: 0;
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-body-large);
    }
    .access mat-icon {
      flex: none;
      color: var(--mat-sys-on-surface-variant);
    }
    /* Keeps the floating label inside the scrolling content. */
    mat-form-field {
      margin-top: var(--ui-space-1);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ShareAuditDialogComponent {
  protected readonly data = inject<ShareAuditDialogData>(MAT_DIALOG_DATA);
  private readonly api = inject(ApiClient);
  private readonly clipboard = inject(Clipboard);
  private readonly dialog = inject(MatDialogRef<ShareAuditDialogComponent>);
  private readonly origin = inject(DOCUMENT).location.origin;
  private readonly snackBar = inject(MatSnackBar);
  protected readonly saving = signal(false);
  protected readonly error = signal('');
  protected readonly link = computed(() => {
    const { auditId, isPublic, shareToken } = this.data;
    if (isPublic) return `${this.origin}/audits/user-flow/${auditId}`;
    const token = shareToken();
    return token && `${this.origin}/shared/user-flow/${auditId}?share=${token}`;
  });

  protected createOrCopyLink(): void {
    if (this.saving()) return;
    const link = this.link();
    if (link) {
      this.copy(link);
      return;
    }
    this.save(
      this.api.shareAudit(this.data.auditId).pipe(map(({ shareToken }) => shareToken)),
      'The link could not be created. Please try again.',
    );
  }

  protected stopSharing(): void {
    this.save(
      this.api.unshareAudit(this.data.auditId).pipe(map(() => null)),
      'The audit is still shared. Please try again.',
    );
  }

  private copy(link: string): void {
    if (!this.clipboard.copy(link)) {
      this.error.set('The link could not be copied. Select it and copy it yourself.');
      return;
    }
    this.dialog.close();
    this.snackBar.open('Link copied', undefined, { duration: 4000 });
  }

  private save(change: Observable<string | null>, problem: string): void {
    this.saving.set(true);
    this.error.set('');
    change.pipe(finalize(() => this.saving.set(false))).subscribe({
      next: (token) => this.data.shareToken.set(token),
      error: () => this.error.set(problem),
    });
  }
}
