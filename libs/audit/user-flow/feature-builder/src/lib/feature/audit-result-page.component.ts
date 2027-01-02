import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { MatButton } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIcon } from '@angular/material/icon';
import { catchError, firstValueFrom, map, of, startWith, switchMap } from 'rxjs';

import { MessageComponent } from '@app-speed/ui/message';
import {
  PageHeaderActionsDirective,
  PageHeaderComponent,
  PageHeaderNavigationDirective,
} from '@app-speed/ui/page-header';
import type {
  CronAuditDialogComponent,
  CronAuditDialogData,
  CronAuditDialogResult,
} from '@app-speed/audit/core/feature-cron';
import { measurementType } from '@app-speed/audit/user-flow/domain';
import { UserFlowAuditPageComponent } from '@app-speed/audit/user-flow/feature-viewer';
import { ApiClient, AuditProgressService } from '@app-speed/audit/user-flow/portal-data-access';

import type { AuditDetails } from '../audit-details';
import { AuditBuilderComponent } from '../components/audit-builder.component';
import { ShareAuditDialogComponent, type ShareAuditDialogData } from '../components/share-audit-dialog.component';

type AuditLoadState =
  | { status: 'loading' }
  | { status: 'loaded'; audit: AuditDetails; shareToken: string | null; canShare: boolean }
  | { status: 'failed'; message: string };

const INITIAL_AUDIT_LOAD_STATE: AuditLoadState = { status: 'loading' };

@Component({
  selector: 'user-flow-audit-result-page',
  imports: [
    AuditBuilderComponent,
    UserFlowAuditPageComponent,
    RouterLink,
    MatButton,
    MatIcon,
    MessageComponent,
    PageHeaderActionsDirective,
    PageHeaderComponent,
    PageHeaderNavigationDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    .audit-header {
      box-sizing: border-box;
      max-width: calc(var(--ui-page-width-medium) + 2 * var(--ui-page-gutter));
      margin: 0 auto;
      padding: var(--ui-space-6) var(--ui-page-gutter) 0;
    }
    .back {
      margin: 0 0 var(--ui-space-4) calc(-1 * var(--ui-space-3));
    }
  `,
  template: `
    <div class="audit-header">
      <ui-page-header eyebrow="Audit" [heading]="loadedAudit()?.title || 'Audit'">
        <a
          uiPageHeaderNavigation
          class="back"
          matButton
          routerLink="/audits/user-flow/history"
          queryParamsHandling="preserve"
        >
          <mat-icon aria-hidden="true">arrow_back</mat-icon>Audit history
        </a>
        @if (canRepeat()) {
          <button uiPageHeaderActions matButton="outlined" type="button" (click)="repeatAudit()">
            <mat-icon aria-hidden="true">autorenew</mat-icon>Repeat
          </button>
        }
        @if (showShare()) {
          <button uiPageHeaderActions matButton="outlined" type="button" (click)="shareAudit()">
            <mat-icon aria-hidden="true">{{ shareToken() ? 'link' : 'share' }}</mat-icon
            >{{ shareToken() ? 'Shared' : 'Share' }}
          </button>
        }
      </ui-page-header>
      @if (loadError(); as message) {
        <ui-message data-testid="audit-inline-error" tone="error">{{ message }}</ui-message>
      }
    </div>
    @if (loadedAudit(); as audit) {
      <ui-audit-builder
        [initialAudit]="audit"
        [modifying]="false"
        [primaryAction]="primaryAction()"
        [collapseSteps]="true"
        (forked)="forkAudit(audit)"
      />
      <user-flow-audit-page [id]="id()" />
    }
  `,
})
export class AuditResultPageComponent {
  readonly id = input.required<string>();
  /** From the URL. Public audits have none. */
  readonly projectId = input<string>();
  private readonly api = inject(ApiClient);
  private readonly progress = inject(AuditProgressService);
  private readonly router = inject(Router);
  private readonly dialog = inject(MatDialog);

  readonly stage = toSignal(
    toObservable(this.id).pipe(
      switchMap((auditId) => {
        this.progress.watchAudit(auditId);
        return this.progress.stageName$;
      }),
    ),
    { initialValue: 'scheduling' },
  );
  private readonly auditLoadState$ = toObservable(this.id).pipe(
    switchMap((auditId) =>
      this.api.findAudit(auditId).pipe(
        map(({ audit, shareToken = null, canShare = false }): AuditLoadState => ({
          status: 'loaded',
          audit,
          shareToken,
          canShare,
        })),
        catchError(() =>
          of<AuditLoadState>({
            status: 'failed',
            message: 'Unable to load this audit. It may not exist, or you may not have access.',
          }),
        ),
        startWith(INITIAL_AUDIT_LOAD_STATE),
      ),
    ),
  );
  readonly auditLoadState = toSignal(this.auditLoadState$, { initialValue: INITIAL_AUDIT_LOAD_STATE });
  readonly loadedAudit = computed(() => {
    const state = this.auditLoadState();
    return state.status === 'loaded' ? state.audit : null;
  });
  readonly shareToken = linkedSignal(() => {
    const state = this.auditLoadState();
    return state.status === 'loaded' ? state.shareToken : null;
  });
  private readonly canShare = computed(() => {
    const state = this.auditLoadState();
    return state.status === 'loaded' && state.canShare;
  });
  /** Everyone can pass on a link that exists. Only some members can create one. */
  protected readonly showShare = computed(
    () => this.loadedAudit() !== null && (!this.projectId() || this.canShare() || this.shareToken() !== null),
  );
  /** Cron Audits belong to a project and compare Lighthouse metrics, which traces don't have. */
  protected readonly canRepeat = computed(() => {
    const audit = this.loadedAudit();
    return (
      !!this.projectId() && this.stage() === 'done' && audit !== null && measurementType(audit.steps) === 'lighthouse'
    );
  });
  readonly loadError = computed(() => {
    const state = this.auditLoadState();
    return state.status === 'failed' ? state.message : null;
  });
  readonly primaryAction = computed<'fork' | 'none'>(() =>
    this.stage() === 'done' || this.stage() === 'failed' ? 'fork' : 'none',
  );

  shareAudit(): void {
    this.dialog.open<ShareAuditDialogComponent, ShareAuditDialogData>(ShareAuditDialogComponent, {
      width: '480px',
      data: {
        auditId: this.id(),
        isPublic: !this.projectId(),
        canShare: this.canShare(),
        shareToken: this.shareToken,
      },
    });
  }

  async repeatAudit(): Promise<void> {
    // Loaded on demand: most visits only read the report.
    const cron = await import('@app-speed/audit/core/feature-cron');
    const dialog = this.dialog.open<CronAuditDialogComponent, CronAuditDialogData, CronAuditDialogResult>(
      cron.CronAuditDialogComponent,
      { width: '440px', data: { auditId: this.id() } },
    );
    const cronAuditId = await firstValueFrom(dialog.afterClosed());
    if (cronAuditId)
      await this.router.navigate(['/audits/cron', cronAuditId], {
        queryParams: { projectId: this.projectId() },
      });
  }

  forkAudit(audit: AuditDetails): void {
    void this.router.navigate(['/audits/user-flow'], {
      queryParams: { ['audit-details']: JSON.stringify(audit) },
      queryParamsHandling: 'merge',
    });
  }
}
