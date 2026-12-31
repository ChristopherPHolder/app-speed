import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { MatButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import type { TraceResult } from '@app-speed/audit/user-flow/domain';
import { EmptyStateActionsDirective, EmptyStateComponent } from '@app-speed/ui/empty-state';
import { StatusChipComponent } from '@app-speed/ui/status-chip';
import { catchError, map, type Observable, of, startWith, switchMap } from 'rxjs';

import { TraceAnalyzer, TraceTooLargeError } from './trace-analyzer';
import { formatBytes, formatDuration } from './trace-format';
import type { TraceReport } from './trace-report';
import { TraceReportComponent } from './trace-report.component';

type Problem = { heading: string; description: string; retry?: boolean };
/** Empty while the trace loads, and only the file while it is analysed. */
type State = { file?: Blob; report?: TraceReport; problem?: Problem };

/** Downloads a trace of an audit, analyses it in the browser and shows it. */
@Component({
  selector: 'viewer-trace-result',
  imports: [
    EmptyStateActionsDirective,
    EmptyStateComponent,
    MatButton,
    MatIcon,
    MatProgressSpinner,
    StatusChipComponent,
    TraceReportComponent,
  ],
  template: `
    <header>
      <mat-icon class="badge" svgIcon="trace-badge" aria-hidden="true" />
      <h2>{{ trace().name }}</h2>
      <ui-status-chip icon="schedule">{{ duration() }}</ui-status-chip>
      <ui-status-chip icon="description">{{ size() }}</ui-status-chip>
      @if (throttling(); as throttling) {
        <ui-status-chip icon="speed">{{ throttling }}</ui-status-chip>
      }
      @if (trace().incomplete) {
        <ui-status-chip tone="warning" icon="warning">Incomplete</ui-status-chip>
      }
      <button matButton="outlined" type="button" class="download" [disabled]="!state().file" (click)="download()">
        <mat-icon>download</mat-icon>
        Download trace
      </button>
    </header>

    @if (state().report; as report) {
      <viewer-trace-report [report]="report" />
    } @else if (state().problem; as problem) {
      <ui-empty-state icon="timeline" role="alert" [heading]="problem.heading">
        {{ problem.description }}
        @if (problem.retry) {
          <button uiEmptyStateActions matButton type="button" (click)="reload()">Try again</button>
        }
      </ui-empty-state>
    } @else {
      <div class="loading" role="status">
        <mat-spinner diameter="32" />
        {{ state().file ? 'Analysing trace…' : 'Loading trace…' }}
      </div>
    }
  `,
  styles: `
    :host {
      display: block;
      max-width: 1200px;
      margin: var(--ui-space-6) auto;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--ui-space-2);
      margin-bottom: var(--ui-space-4);
    }
    .badge {
      width: 28px;
      height: 28px;
    }
    h2 {
      margin: 0 var(--ui-space-2) 0 0;
      font: var(--mat-sys-title-large);
      overflow-wrap: anywhere;
    }
    .download {
      margin-inline-start: auto;
    }
    .loading {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: var(--ui-space-3);
      min-height: 320px;
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-body-large);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TraceResultComponent {
  readonly auditId = input.required<string>();
  readonly trace = input.required<TraceResult>();
  readonly #analyzer = inject(TraceAnalyzer);
  readonly #http = inject(HttpClient);
  readonly #attempt = signal(1);
  readonly #request = computed(() => ({
    url: `/api/audits/user-flow/${this.auditId()}/traces/${this.trace().file}`,
    attempt: this.#attempt(),
  }));

  protected readonly state = toSignal<State, State>(
    toObservable(this.#request).pipe(switchMap(({ url }) => this.#load(url))),
    {
      initialValue: {},
    },
  );
  protected readonly size = computed(() => formatBytes(this.trace().sizeBytes));
  protected readonly duration = computed(() => formatDuration(this.trace().durationMs));
  protected readonly throttling = computed(() => {
    const throttling = this.trace().throttling;
    return throttling && describeThrottling(throttling);
  });

  protected reload(): void {
    this.#attempt.update((attempt) => attempt + 1);
  }

  protected download(): void {
    const { file } = this.state();
    if (!file) return;
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${this.trace().name.replace(/[^\p{L}\p{N}._-]+/gu, '-')}.json.gz`;
    link.click();
    // Safari reads the file only after the click has been handled.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  #load(url: string): Observable<State> {
    return this.#http.get(url, { responseType: 'blob' }).pipe(
      switchMap((file) =>
        this.#analyzer.analyze(file).pipe(
          map((report): State => ({ file, report })),
          startWith({ file }),
          catchError((error: unknown) => of({ file, problem: describeProblem(error) })),
        ),
      ),
      startWith({}),
      catchError((error: unknown) => of({ problem: describeProblem(error) })),
    );
  }
}

const describeThrottling = ({
  latencyMs,
  downloadKbps,
  cpuSlowdown,
}: NonNullable<TraceResult['throttling']>): string => {
  const limits = [
    ...(downloadKbps > 0 ? [`${downloadKbps / 1000} Mbps`] : []),
    ...(latencyMs > 0 ? [`${latencyMs} ms latency`] : []),
    ...(cpuSlowdown > 1 ? [`${cpuSlowdown}× slower CPU`] : []),
  ];
  return limits.join(', ') || 'No throttling';
};

const describeProblem = (error: unknown): Problem => {
  if (error instanceof HttpErrorResponse) {
    if (error.status === 404) {
      return { heading: 'Trace not found', description: 'The file of this trace is no longer stored.' };
    }
    if (error.status === 401 || error.status === 403) {
      return { heading: 'No access to this trace', description: 'Sign in with an account that can see this audit.' };
    }
    return { heading: 'Trace not loaded', description: 'Check your connection and try again.', retry: true };
  }
  const openElsewhere = 'Download it and open it in the Performance panel of Chrome DevTools.';
  return error instanceof TraceTooLargeError
    ? { heading: 'Trace too large to show here', description: openElsewhere }
    : { heading: 'Trace not readable', description: openElsewhere };
};
