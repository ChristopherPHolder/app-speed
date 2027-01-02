import { Subscription } from 'rxjs';
import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { onAgentChange } from '@app-speed/audit/core/portal-ui';
import {
  type AuditHistoryRouteConfig,
  AuditRunStatus,
  AuditResultStatus,
  AuditRunSummary,
  DEFAULT_AUDIT_RUN_FILTER,
} from './api/audit-history.models';
import { AuditHistoryApiService } from './api/audit-history-api.service';
import { AuditHistoryTableComponent } from './components/audit-history-table.component';

@Component({
  selector: 'portal-audit-history-page',
  standalone: true,
  imports: [CommonModule, AuditHistoryTableComponent],
  template: `
    <ui-audit-history-table
      [runs]="runs()"
      [search]="search()"
      [outcome]="outcome()"
      [measurementType]="measurementType()"
      (searchChanged)="changeSearch($event)"
      (outcomeChanged)="changeOutcome($event)"
      (measurementTypeChanged)="changeMeasurementType($event)"
      [includeCronAudits]="includeCronAudits()"
      (includeCronAuditsChanged)="changeIncludeCronAudits($event)"
      [loading]="loading()"
      [errorMessage]="errorMessage()"
      [activeStatuses]="activeStatuses()"
      [hasPreviousPage]="hasPreviousPage()"
      [hasNextPage]="hasNextPage()"
      (refreshClicked)="refresh()"
      (statusToggled)="toggleStatus($event)"
      (previousPage)="goToPreviousPage()"
      (nextPage)="goToNextPage()"
      (runSelected)="openRun($event)"
    />
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AuditHistoryPageComponent {
  private readonly destroyRef = inject(DestroyRef);
  private readonly api = inject(AuditHistoryApiService);
  private readonly router = inject(Router);
  private readonly config = inject(ActivatedRoute).snapshot.data['auditHistory'] as AuditHistoryRouteConfig;

  private request?: Subscription;
  readonly search = signal('');
  readonly outcome = signal<AuditResultStatus | null>(null);
  readonly measurementType = signal<string | null>(null);
  /** Cron Audits run many times a day, so their runs stay out until someone asks for them. */
  readonly includeCronAudits = signal(false);
  readonly runs = signal<ReadonlyArray<AuditRunSummary>>([]);
  readonly loading = signal(true);
  readonly errorMessage = signal<string | null>(null);
  readonly activeStatuses = signal<ReadonlyArray<AuditRunStatus>>([...DEFAULT_AUDIT_RUN_FILTER]);

  readonly #limit = 25;
  readonly #currentCursor = signal<string | null>(null);
  readonly #nextCursor = signal<string | null>(null);
  readonly #previousCursors = signal<ReadonlyArray<string | null>>([]);

  readonly hasPreviousPage = computed(() => this.#previousCursors().length > 0);
  readonly hasNextPage = computed(() => this.#nextCursor() !== null);

  constructor() {
    this.refresh();
    onAgentChange(() => this.refresh());
  }

  refresh() {
    this.request?.unsubscribe();
    this.loading.set(true);
    this.errorMessage.set(null);

    const selectedStatuses = this.activeStatuses();
    const useStatusFilter = selectedStatuses.length === DEFAULT_AUDIT_RUN_FILTER.length ? undefined : selectedStatuses;

    this.request = this.api
      .listHistory(this.config.endpoint, {
        limit: this.#limit,
        cursor: this.#currentCursor(),
        status: useStatusFilter,
        ...(this.search() ? { search: this.search() } : {}),
        ...(this.outcome() ? { outcome: this.outcome() ?? undefined } : {}),
        ...(this.measurementType() ? { measurementType: this.measurementType() ?? undefined } : {}),
        ...(this.includeCronAudits() ? { includeCronAudits: true } : {}),
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (page) => {
          this.runs.set(page.items);
          this.#nextCursor.set(page.nextCursor);
          this.loading.set(false);
        },
        error: () => {
          this.loading.set(false);
          this.errorMessage.set('Unable to load audit history. Please try again.');
        },
      });
  }

  private resetPagination() {
    this.#currentCursor.set(null);
    this.#nextCursor.set(null);
    this.#previousCursors.set([]);
  }

  changeSearch(value: string) {
    const search = value.trim();
    if (search === this.search()) return;
    this.search.set(search);
    this.resetPagination();
    this.refresh();
  }

  changeOutcome(outcome: AuditResultStatus | null) {
    if (outcome === this.outcome()) return;
    this.outcome.set(outcome);
    this.resetPagination();
    this.refresh();
  }

  changeMeasurementType(type: string | null) {
    if (type === this.measurementType()) return;
    this.measurementType.set(type);
    this.resetPagination();
    this.refresh();
  }

  changeIncludeCronAudits(include: boolean) {
    if (include === this.includeCronAudits()) return;
    this.includeCronAudits.set(include);
    this.resetPagination();
    this.refresh();
  }

  toggleStatus(status: AuditRunStatus) {
    const current = this.activeStatuses();
    const hasStatus = current.includes(status);
    const nextStatuses = hasStatus ? current.filter((item) => item !== status) : [...current, status];

    // Keep at least one active status filter.
    if (nextStatuses.length === 0) {
      return;
    }

    const orderedStatuses = DEFAULT_AUDIT_RUN_FILTER.filter((item) => nextStatuses.includes(item));
    this.activeStatuses.set(orderedStatuses);
    this.#currentCursor.set(null);
    this.#nextCursor.set(null);
    this.#previousCursors.set([]);
    this.refresh();
  }

  goToNextPage() {
    const next = this.#nextCursor();
    if (!next) {
      return;
    }

    this.#previousCursors.update((history) => [...history, this.#currentCursor()]);
    this.#currentCursor.set(next);
    this.refresh();
  }

  goToPreviousPage() {
    const history = this.#previousCursors();
    if (history.length === 0) {
      return;
    }

    const previousCursor = history[history.length - 1] ?? null;
    this.#previousCursors.set(history.slice(0, -1));
    this.#currentCursor.set(previousCursor);
    this.refresh();
  }

  openRun(run: AuditRunSummary) {
    void this.router.navigate(this.config.resultRoute(run), { queryParamsHandling: 'preserve' });
  }
}
