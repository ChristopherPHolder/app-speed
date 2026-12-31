import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import type { UserFlowResult } from '@app-speed/audit/user-flow/domain';

import { calculateCategoryFraction, shouldDisplayAsFraction } from '../lighthouse-report-utils';
import { ViewerStepDetailComponent } from '../steps/viewer-step-details.component';
import { type AuditSummary, AuditSummaryComponent, fitScreenshotPreview } from '../summary/audit-summary.component';

/** Shows the steps of a Lighthouse result. The URL fragment `#step-n` selects one. */
@Component({
  selector: 'viewer-lighthouse-result',
  template: `
    <ui-audit-summary [(activeIndex)]="activeIndex" [auditSummary]="auditSummary()" />
    @if (activeStep(); as step) {
      <viewer-step-detail [stepDetails]="step" />
    }
  `,
  styles: `
    :host {
      display: block;
    }
  `,
  imports: [AuditSummaryComponent, ViewerStepDetailComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LighthouseResultComponent {
  readonly flowResult = input.required<UserFlowResult>();
  readonly #route = inject(ActivatedRoute);
  readonly #router = inject(Router);
  readonly #fragment = toSignal(this.#route.fragment);

  readonly activeIndex = linkedSignal(() => stepIndex(this.#fragment(), this.flowResult().steps.length));
  readonly activeStep = computed(() => this.flowResult().steps[this.activeIndex()]);
  readonly auditSummary = computed<AuditSummary>(() =>
    this.flowResult().steps.map(
      ({ lhr: { fullPageScreenshot, categories, gatherMode, audits }, name, softNavigation }) => {
        const screenshot = fullPageScreenshot?.screenshot;
        return {
          screenShot: screenshot?.data || '',
          screenShotSize: fitScreenshotPreview(screenshot?.width ?? 0, screenshot?.height ?? 0),
          title: name,
          subTitle: softNavigation ? 'soft navigation' : gatherMode,
          shouldDisplayAsFraction: shouldDisplayAsFraction(gatherMode),
          categoryScores: Object.values(categories).map((category) => ({
            name: category.title,
            asFraction: calculateCategoryFraction({
              ...category,
              auditRefs: category.auditRefs.map((ref) => ({ ...ref, result: audits[ref.id] })),
            }),
            score: parseInt(((category.score || 0) * 100).toFixed(0), 10),
          })),
        };
      },
    ),
  );

  constructor() {
    effect(() => {
      if (!this.activeStep()) return;

      void this.#router.navigate([], {
        relativeTo: this.#route,
        fragment: `step-${this.activeIndex() + 1}`,
        queryParamsHandling: 'preserve',
        replaceUrl: true,
      });
    });
  }
}

/** The zero-based step a fragment such as `step-2` selects, or the first step if there is no such step. */
const stepIndex = (fragment: string | null | undefined, stepCount: number) => {
  const step = Number(fragment?.match(/^step-(\d+)$/)?.[1]);
  return step >= 1 && step <= stepCount ? step - 1 : 0;
};
