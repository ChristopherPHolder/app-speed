import { DatePipe, TitleCasePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  linkedSignal,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatButtonToggle, MatButtonToggleGroup } from '@angular/material/button-toggle';
import { MatDialog } from '@angular/material/dialog';
import { MatFormField, MatLabel } from '@angular/material/form-field';
import { MatIcon } from '@angular/material/icon';
import { MatMenu, MatMenuItem, MatMenuTrigger } from '@angular/material/menu';
import { MatProgressBar } from '@angular/material/progress-bar';
import { MatOption, MatSelect } from '@angular/material/select';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTooltip } from '@angular/material/tooltip';
import { Router, RouterLink } from '@angular/router';
import { onAgentChange } from '@app-speed/audit/core/portal-ui';
import { ConfirmDialogComponent, type ConfirmDialogData } from '@app-speed/ui/confirm-dialog';
import { EmptyStateActionsDirective, EmptyStateComponent } from '@app-speed/ui/empty-state';
import { MessageActionsDirective, MessageComponent } from '@app-speed/ui/message';
import { PageComponent } from '@app-speed/ui/page';
import {
  PageHeaderActionsDirective,
  PageHeaderComponent,
  PageHeaderNavigationDirective,
} from '@app-speed/ui/page-header';
import { StatusChipComponent } from '@app-speed/ui/status-chip';
import { TrendChartComponent } from '@app-speed/ui/trend-chart';
import { finalize, type Observable, type Subscription } from 'rxjs';

import {
  CronAuditApiService,
  type CronAuditDetail,
  cronAuditResource,
  type CronAuditRoute,
  type CronCheck,
  type CronSeriesPoint,
  cronSeriesResource,
  type CronTrend,
  latestOf,
  problemOf,
} from './api/cron-audit-api.service';
import {
  CronAuditDialogComponent,
  type CronAuditDialogData,
  type CronAuditDialogResult,
} from './components/cron-audit-dialog.component';
import {
  checkStatusOf,
  formatMetric,
  isImprovement,
  runsLabel,
  settingsLabel,
  stateOf,
  stepLabel,
} from './cron-format';
import { chartMarkers, chartPoints } from './cron-series';
import { isCheckExpected, whileOpen } from './while-open';

type Run = CronCheck['runs'][number];

@Component({
  selector: 'lib-cron-audit-page',
  imports: [
    DatePipe,
    EmptyStateActionsDirective,
    EmptyStateComponent,
    MatButton,
    MatButtonToggle,
    MatButtonToggleGroup,
    MatFormField,
    MatIcon,
    MatIconButton,
    MatLabel,
    MatMenu,
    MatMenuItem,
    MatMenuTrigger,
    MatOption,
    MatProgressBar,
    MatSelect,
    MatTooltip,
    MessageActionsDirective,
    MessageComponent,
    PageComponent,
    PageHeaderActionsDirective,
    PageHeaderComponent,
    PageHeaderNavigationDirective,
    RouterLink,
    StatusChipComponent,
    TrendChartComponent,
  ],
  providers: [TitleCasePipe],
  templateUrl: './cron-audit-page.component.html',
  styleUrl: './cron-audit-page.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CronAuditPageComponent {
  readonly id = input.required<string>();
  /** From the route. */
  readonly auditRoute = input.required<CronAuditRoute>();

  private readonly api = inject(CronAuditApiService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly dialog = inject(MatDialog);
  private readonly router = inject(Router);
  private readonly snackBar = inject(MatSnackBar);
  private readonly titleCase = inject(TitleCasePipe);

  protected readonly periods = [7, 30, 90];
  protected readonly days = signal(30);
  protected readonly saving = signal(false);

  protected readonly auditResource = cronAuditResource(this.id);
  protected readonly audit = latestOf(this.auditResource);
  /** Starts with a step that changed, because that is what a person comes to see. */
  protected readonly step = linkedSignal<CronAuditDetail | undefined, number | undefined>({
    source: this.audit,
    computation: (audit, previous) =>
      audit?.steps.find(({ stepIndex }) => stepIndex === previous?.value)?.stepIndex ??
      audit?.changes.at(0)?.stepIndex ??
      audit?.steps.at(0)?.stepIndex,
  });
  protected readonly seriesResource = cronSeriesResource(() => {
    const step = this.step();
    return step === undefined ? undefined : { id: this.id(), step, days: this.days() };
  });
  protected readonly series = latestOf(this.seriesResource);

  protected readonly description = computed(() => {
    const audit = this.audit();
    return audit && [settingsLabel(audit), this.titleCase.transform(audit.device)].filter(Boolean).join(' · ');
  });
  protected readonly selectedMetric = signal<CronTrend['metric'] | null>(null);
  private readonly trend = computed(() => {
    const trends = this.series()?.trends ?? [];
    return (
      trends.find(({ metric }) => metric === this.selectedMetric()) ??
      trends.find(({ change }) => change) ??
      trends.at(0)
    );
  });
  protected readonly metric = computed(() => this.trend()?.metric);
  protected readonly tiles = computed(() =>
    (this.series()?.trends ?? []).map(({ metric, label, unit, usualRange: range, change }) => {
      const points = chartPoints(this.series()?.points ?? [], metric);
      const latest = points.findLast(({ value }) => value !== null)?.value;
      return {
        metric,
        label,
        points,
        range,
        value: latest === null || latest === undefined ? '–' : formatMetric(unit, latest),
        usual: range && `${formatMetric(unit, range.low)} – ${formatMetric(unit, range.high)}`,
        change: change && { up: change === 'UP', better: isImprovement(unit, change) },
      };
    }),
  );
  protected readonly chart = computed(() => {
    const trend = this.trend();
    if (!trend) return null;
    const { metric, label, unit, usualRange: range } = trend;
    return {
      label,
      range,
      points: chartPoints(this.series()?.points ?? [], metric),
      max: unit === 'score' ? 100 : undefined,
      format: (value: number) => formatMetric(unit, value),
    };
  });
  protected readonly markers = computed(() => chartMarkers(this.series()?.points ?? []));
  protected readonly selectedCheck = signal<string | null>(null);
  protected readonly selected = computed(() => {
    const points = this.series()?.points ?? [];
    const point = points.find(({ checkId }) => checkId === this.selectedCheck()) ?? points.at(-1);
    const trend = this.trend();
    if (!point || !trend) return null;
    const format = (value: number) => formatMetric(trend.unit, value);
    const value: CronSeriesPoint['values'][string] | undefined = point.values[trend.metric];
    return {
      dueAt: point.dueAt,
      failed: point.status === 'FAILURE',
      value: value ? format(value.median) : null,
      spread:
        value && value.sampleCount > 1
          ? `${format(value.min)} – ${format(value.max)} in ${value.sampleCount} runs`
          : '',
      tools: [
        point.lighthouseVersion && `Lighthouse ${point.lighthouseVersion}`,
        point.chromeVersion && `Chrome ${point.chromeVersion.split('.')[0]}`,
      ]
        .filter(Boolean)
        .join(' · '),
      auditId: point.representativeAuditId,
    };
  });

  protected readonly checks = signal<ReadonlyArray<CronCheck>>([]);
  protected readonly nextCursor = signal<string | null>(null);
  protected readonly loadingChecks = signal(false);
  private checksRequest?: Subscription;
  protected readonly failedRun = computed(() =>
    this.audit()?.lastCheck?.runs.find(({ resultStatus }) => resultStatus === 'FAILURE'),
  );

  protected readonly now = whileOpen((now) => {
    const audit = this.audit();
    if (audit && isCheckExpected(audit, now)) this.auditResource.reload();
  });
  protected readonly checkStatusOf = checkStatusOf;
  protected readonly runsLabel = runsLabel;
  protected readonly stateOf = stateOf;
  protected readonly stepLabel = stepLabel;

  constructor() {
    onAgentChange(() => this.auditResource.reload());
    // A check that started or finished shows in the audit first. Everything else follows it.
    const progress = computed(() => {
      const audit = this.audit();
      return audit && JSON.stringify([audit.cronAuditId, audit.status, audit.lastCheck]);
    });
    let seen: string | undefined;
    effect(() => {
      const current = progress();
      if (current === undefined) return;
      untracked(() => {
        this.loadChecks(null);
        if (seen !== undefined) this.seriesResource.reload();
      });
      seen = current;
    });
  }

  protected loadChecks(cursor: string | null): void {
    this.checksRequest?.unsubscribe();
    this.loadingChecks.set(true);
    this.checksRequest = this.api
      .listChecks(this.id(), cursor)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.loadingChecks.set(false)),
      )
      .subscribe({
        next: ({ items, nextCursor }) => {
          this.checks.update((checks) => (cursor === null ? items : [...checks, ...items]));
          this.nextCursor.set(nextCursor);
        },
        error: (error: unknown) => this.report(error, 'The checks could not be loaded.'),
      });
  }

  protected reportOf(auditId: string) {
    return this.auditRoute()({ kind: this.audit()?.kind ?? '', auditId });
  }

  protected runIcon({ representativeAuditId }: CronCheck, { auditId, status, resultStatus }: Run) {
    if (resultStatus === 'FAILURE') return 'cancel';
    if (resultStatus === 'SUCCESS') return auditId === representativeAuditId ? 'stars' : 'check_circle';
    return status === 'IN_PROGRESS' ? 'pending' : 'schedule';
  }

  protected runLabel({ representativeAuditId }: CronCheck, { auditId, resultStatus }: Run, index: number) {
    const outcome =
      auditId === representativeAuditId
        ? 'closest to the median'
        : resultStatus === 'SUCCESS'
          ? 'succeeded'
          : resultStatus === 'FAILURE'
            ? 'failed'
            : 'not finished';
    return `run ${index + 1}, ${outcome}`;
  }

  protected pause(): void {
    this.change(this.api.pause(this.id()), 'It could not be paused. Please try again.');
  }

  protected resume(): void {
    this.change(this.api.resume(this.id()), 'It could not be resumed. Please try again.');
  }

  protected edit({ cronAuditId, intervalHours, samples, pauseAfterFailures }: CronAuditDetail): void {
    this.dialog
      .open<CronAuditDialogComponent, CronAuditDialogData, CronAuditDialogResult>(CronAuditDialogComponent, {
        width: '440px',
        data: { cronAuditId, settings: { intervalHours, samples, pauseAfterFailures } },
      })
      .afterClosed()
      .subscribe((changed) => {
        if (changed) this.auditResource.reload();
      });
  }

  protected delete({ title }: CronAuditDetail): void {
    this.dialog
      .open<ConfirmDialogComponent, ConfirmDialogData, boolean>(ConfirmDialogComponent, {
        data: {
          title: 'Delete this Cron Audit?',
          message: `“${title}” stops and its charts are deleted. Its audit runs stay.`,
          label: 'Delete',
        },
      })
      .afterClosed()
      .subscribe((confirmed) => {
        if (!confirmed) return;
        this.api.delete(this.id()).subscribe({
          next: () => void this.router.navigate(['/audits/cron'], { queryParamsHandling: 'preserve' }),
          error: (error: unknown) => this.report(error, 'It could not be deleted. Please try again.'),
        });
      });
  }

  private change(request: Observable<unknown>, problem: string): void {
    this.saving.set(true);
    request.pipe(finalize(() => this.saving.set(false))).subscribe({
      next: () => this.auditResource.reload(),
      error: (error: unknown) => this.report(error, problem),
    });
  }

  private report(error: unknown, problem: string): void {
    this.snackBar.open(problemOf(error, problem), undefined, { duration: 6000 });
  }
}
