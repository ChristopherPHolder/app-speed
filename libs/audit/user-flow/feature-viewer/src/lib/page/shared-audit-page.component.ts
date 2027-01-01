import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { MatButton } from '@angular/material/button';
import { Meta } from '@angular/platform-browser';
import { ApiClient } from '@app-speed/audit/user-flow/portal-data-access';
import { EmptyStateActionsDirective, EmptyStateComponent } from '@app-speed/ui/empty-state';
import { PageHeaderComponent } from '@app-speed/ui/page-header';
import { StatusChipComponent } from '@app-speed/ui/status-chip';
import { catchError, map, type Observable, of, startWith, switchMap } from 'rxjs';

import { UserFlowAuditPageComponent } from './user-flow-audit-page.component';

type State = { title?: string; device?: 'mobile' | 'desktop'; problem?: 'not-shared' | 'not-loaded' };

/** What a share link opens: the results of one audit, for people who may not have an account. */
@Component({
  selector: 'viewer-shared-audit-page',
  imports: [
    EmptyStateActionsDirective,
    EmptyStateComponent,
    MatButton,
    PageHeaderComponent,
    StatusChipComponent,
    UserFlowAuditPageComponent,
  ],
  template: `
    @let audit = state();
    @if (audit.problem === 'not-shared') {
      <ui-empty-state icon="link_off" role="alert" heading="This link doesn't work">
        The audit is no longer shared, or the link is incomplete. Ask the person who sent it for a new one.
      </ui-empty-state>
    } @else if (audit.problem) {
      <ui-empty-state icon="cloud_off" role="alert" heading="Audit not loaded">
        Check your connection and try again.
        <button uiEmptyStateActions matButton type="button" (click)="reload()">Try again</button>
      </ui-empty-state>
    } @else if (audit.title) {
      <div class="header">
        <ui-page-header eyebrow="Shared audit" [heading]="audit.title">
          @if (audit.device === 'mobile') {
            <ui-status-chip icon="smartphone">Mobile</ui-status-chip>
          } @else {
            <ui-status-chip icon="desktop_windows">Desktop</ui-status-chip>
          }
        </ui-page-header>
      </div>
      <user-flow-audit-page [id]="id()" />
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .header {
      box-sizing: border-box;
      max-width: calc(var(--ui-page-width-medium) + 2 * var(--ui-page-gutter));
      margin: 0 auto;
      padding: var(--ui-space-6) var(--ui-page-gutter) 0;
    }
    ui-status-chip {
      justify-self: start;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SharedAuditPageComponent {
  readonly id = input.required<string>();
  readonly #api = inject(ApiClient);
  readonly #attempt = signal(1);
  readonly #request = computed(() => ({ id: this.id(), attempt: this.#attempt() }));

  protected readonly state = toSignal<State, State>(
    toObservable(this.#request).pipe(switchMap(({ id }) => this.#load(id))),
    { initialValue: {} },
  );

  constructor() {
    // A link that ends up on a public page must not lead search engines to a private audit.
    const meta = inject(Meta);
    meta.updateTag({ name: 'robots', content: 'noindex' });
    inject(DestroyRef).onDestroy(() => meta.removeTag('name="robots"'));
  }

  protected reload(): void {
    this.#attempt.update((attempt) => attempt + 1);
  }

  #load(id: string): Observable<State> {
    return this.#api.findSummary(id).pipe(
      map(({ title, device }): State => ({ title, device })),
      catchError((error: unknown) =>
        of<State>({
          problem: error instanceof HttpErrorResponse && error.status === 404 ? 'not-shared' : 'not-loaded',
        }),
      ),
      startWith({}),
    );
  }
}
