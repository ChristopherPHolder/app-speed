import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import type { MeasurementResult, UserFlowFailureSchema, UserFlowResult } from '@app-speed/audit/user-flow/domain';
import { switchMap } from 'rxjs';

import { TraceResultComponent } from '../trace/trace-result.component';
import { LighthouseResultComponent } from './lighthouse-result.component';

/** Results arrive as JSON, so the content of each type is narrowed here and not in the schema. */
type ViewerResult<Result = MeasurementResult> = Result extends { type: 'lighthouse' }
  ? Result & { flowResult: UserFlowResult }
  : Result;

type Failure = Omit<typeof UserFlowFailureSchema.Type, 'partialResults' | 'partialResult'> & {
  partialResults?: ReadonlyArray<ViewerResult>;
  partialResult?: UserFlowResult;
};

/** The API and the portal deploy separately, so `result` and `partialResult` from an older API still work. */
type ResultResponse =
  | { status: 'SUCCESS'; results?: ReadonlyArray<ViewerResult>; result?: UserFlowResult }
  | { status: 'FAILURE'; error: Failure };

const typedResults = (
  results: ReadonlyArray<ViewerResult> | undefined,
  untyped: UserFlowResult | undefined,
): ReadonlyArray<ViewerResult> => results ?? (untyped ? [{ type: 'lighthouse', flowResult: untyped }] : []);

@Component({
  selector: 'viewer-container',
  template: `
    @if (failure(); as error) {
      <section role="alert" class="failure-state">
        <h2>
          Replay failed
          @if (error.diagnostics; as diagnostic) {
            at step {{ diagnostic.stepOrdinal }}
          }
        </h2>
        <p>{{ error.message }}</p>
        @if (error.diagnostics; as diagnostic) {
          <ol>
            @for (step of diagnostic.steps; track step.stepIndex) {
              <li [style.font-weight]="step.status === 'failed' ? 'bold' : 'normal'">
                {{ step.status }}: {{ step.stepType }} {{ step.stepName }}
                @if (step.status === 'failed') {
                  <p>Target: {{ step.targetUrl || 'current page' }} · Timeout: {{ step.timeoutMs }}ms</p>
                  @for (selectors of step.selectors; track $index) {
                    <code>{{ selectors.join(' → ') }}</code>
                  }
                }
              </li>
            }
          </ol>
          <p>{{ diagnostic.evidence }}</p>
        }
        <p>Check that the target exists, update its selector, or increase the step timeout and run the audit again.</p>
        @if (results().length > 0) {
          <p>Completed measurements are available below.</p>
        }
      </section>
    }
    @if (loading()) {
      <div class="loading-state" data-testid="audit-results-loading" role="status" aria-live="polite">
        <mat-spinner diameter="32" />
        <span>Loading audit results...</span>
      </div>
    } @else {
      @for (result of results(); track $index) {
        @switch (result.type) {
          @case ('lighthouse') {
            <viewer-lighthouse-result [flowResult]="result.flowResult" />
          }
          @case ('trace') {
            <viewer-trace-result [auditId]="auditId()" [trace]="result" />
          }
          @default never(result);
        }
      }
    }
  `,
  styles: `
    :host {
      display: block;
    }

    .failure-state {
      margin: var(--ui-space-4) 0;
      padding: var(--ui-space-4);
      border-radius: var(--mat-sys-corner-medium);
      background: var(--mat-sys-error-container);
      color: var(--mat-sys-on-error-container);
    }

    .failure-state h2 {
      margin: 0 0 var(--ui-space-2);
      font: var(--mat-sys-title-medium);
    }

    .loading-state {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: var(--ui-space-3);
      min-height: 320px;
      margin: var(--ui-space-6) 0;
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-body-large);
      text-align: center;
    }
  `,
  imports: [LighthouseResultComponent, MatProgressSpinner, TraceResultComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AuditViewerContainer {
  readonly auditId = input.required<string>();
  readonly #api = inject(HttpClient);
  readonly #response = toSignal(
    toObservable(this.auditId).pipe(
      switchMap((auditId) => this.#api.get<ResultResponse>(`/api/audits/user-flow/${auditId}/result`)),
    ),
  );

  readonly loading = computed(() => !this.#response());
  readonly failure = computed(() => {
    const response = this.#response();
    return response?.status === 'FAILURE' ? response.error : undefined;
  });
  readonly results = computed<ReadonlyArray<ViewerResult>>(() => {
    const response = this.#response();
    if (!response) return [];
    if (response.status === 'SUCCESS') return typedResults(response.results, response.result);
    // Lighthouse returns a result without steps when the audit fails before the first measurement.
    return typedResults(response.error.partialResults, response.error.partialResult).filter(
      (result) => result.type !== 'lighthouse' || result.flowResult.steps.length > 0,
    );
  });
}
