import type { Artifacts, UserFlow } from 'lighthouse';
import { softNavigationStarts } from '@push-based/lighthouse-soft-navigation';
import { ProcessedTrace } from 'lighthouse/core/computed/processed-trace.js';
import { NO_SOFT_NAVIGATION_MESSAGE } from '@app-speed/audit/core/runner';
import type { UserFlowResult, PuppeteerReplayUserflowRunnerSchema } from '@app-speed/audit/user-flow/domain';

import { INP_AUDIT_ID, isSoftNavigation } from './audits';
import { documentNavigationCount, MULTIPLE_NAVIGATION_WARNING, TIMESPAN_SOFT_NAVIGATION_WARNING } from './warnings';

type Flags = NonNullable<Parameters<UserFlow['startNavigation']>[0]>;
type NavigationPlan = readonly ('navigation' | 'soft-navigation')[];
type PendingNavigation = { readonly soft: boolean; readonly finish: () => void; readonly result: Promise<void> };

// Lighthouse's own limits, counted from the start of the step. A longer audit timeout extends them.
const MAX_WAIT_FOR_FCP = 30_000;
const LOAD_MARGIN = 15_000;

export const navigationWaits = (timeout = MAX_WAIT_FOR_FCP) => {
  const maxWaitForFcp = Math.max(timeout, MAX_WAIT_FOR_FCP);
  return { maxWaitForFcp, maxWaitForLoad: maxWaitForFcp + LOAD_MARGIN };
};

export function navigationPlan(recording: typeof PuppeteerReplayUserflowRunnerSchema.Type): NavigationPlan {
  return recording.steps.flatMap<'navigation' | 'soft-navigation'>((step, index) => {
    if (step.type !== 'customStep' || step.name !== 'startNavigation') return [];
    const end = recording.steps.findIndex(
      (candidate, i) => i > index && candidate.type === 'customStep' && candidate.name === 'endNavigation',
    );
    return [
      recording.steps.slice(index + 1, end < 0 ? undefined : end).some((candidate) => candidate.type === 'navigate')
        ? 'navigation'
        : 'soft-navigation',
    ];
  });
}

/** Runs replay steps on a Lighthouse flow, choosing how each navigation step is measured. */
export class ExperimentalUserFlow {
  private nextNavigation = 0;
  private navigation?: PendingNavigation;

  constructor(
    private readonly flow: UserFlow,
    private readonly plan: NavigationPlan = [],
    private readonly timeout = MAX_WAIT_FOR_FCP,
  ) {}

  async startNavigation(flags: Flags = {}): Promise<void> {
    this.assertNoNavigation();
    const soft = (this.plan[this.nextNavigation++] ?? 'soft-navigation') === 'soft-navigation';
    let ready!: () => void;
    let finish!: () => void;
    const setup = new Promise<void>((resolve) => (ready = resolve));
    const interaction = new Promise<void>((resolve) => (finish = resolve));
    // `UserFlow.startNavigation` hides this promise until `endNavigation`. Lighthouse can give up while the
    // recorded actions still run, and an unobserved rejection would end the runner process.
    const result = this.flow.navigate(
      () => {
        ready();
        return interaction;
      },
      soft ? this.softNavigationFlags(flags) : { ...flags, skipAudits: [...(flags.skipAudits ?? []), INP_AUDIT_ID] },
    );
    result.catch(() => undefined);
    this.navigation = { soft, finish, result };
    try {
      await Promise.race([setup, result]);
    } catch (error) {
      this.navigation = undefined;
      throw error;
    }
  }

  async endNavigation(): Promise<void> {
    if (!this.navigation) throw new Error('No navigation in progress');
    const { soft, finish, result } = this.navigation;
    finish();
    try {
      await result;
    } catch (error) {
      if (soft && error instanceof Error && 'code' in error && error.code === 'NO_FCP') {
        throw new Error(NO_SOFT_NAVIGATION_MESSAGE, { cause: error });
      }
      throw error;
    } finally {
      this.navigation = undefined;
    }
  }

  async startTimespan(flags?: Flags): Promise<void> {
    this.assertNoNavigation();
    await this.flow.startTimespan(flags);
  }
  async endTimespan(): Promise<void> {
    await this.flow.endTimespan();
  }
  async snapshot(flags?: Flags): Promise<void> {
    this.assertNoNavigation();
    await this.flow.snapshot(flags);
  }
  createArtifactsJson() {
    return this.flow.createArtifactsJson();
  }
  async createFlowResult(): Promise<UserFlowResult> {
    const result = await this.flow.createFlowResult();
    const { gatherSteps } = this.flow.createArtifactsJson();
    const steps = await Promise.all(
      result.steps.map(async (step, index): Promise<UserFlowResult['steps'][number]> => {
        const { artifacts } = gatherSteps[index];
        const warning = await navigationWarning(artifacts);
        return {
          ...step,
          ...(isSoftNavigation(artifacts) ? { softNavigation: true } : {}),
          lhr: { ...step.lhr, runWarnings: [...step.lhr.runWarnings, ...(warning ? [warning] : [])] },
        };
      }),
    );
    return { ...result, steps };
  }
  dispose(): void {
    this.flow.dispose();
  }

  /**
   * Lighthouse defaults to simulated throttling, which estimates a page load from its document request. A soft
   * navigation has none, so Chrome throttles its network and CPU and the metrics are observed.
   */
  private softNavigationFlags(flags: Flags): Flags {
    return {
      throttlingMethod: 'devtools',
      ...navigationWaits(this.timeout),
      ...flags,
      // The transition starts from the state of the current page.
      disableStorageReset: true,
    };
  }
  private assertNoNavigation(): void {
    if (this.navigation) throw new Error('Navigation already in progress');
  }
}

async function navigationWarning(artifacts: Artifacts): Promise<string | undefined> {
  const { GatherContext, Trace: trace } = artifacts;
  if (GatherContext.gatherMode === 'snapshot' || !Array.isArray(trace?.traceEvents)) return undefined;
  const softNavigations = softNavigationStarts(trace).length;
  if (GatherContext.gatherMode === 'timespan') return softNavigations ? TIMESPAN_SOFT_NAVIGATION_WARNING : undefined;
  const { mainFrameInfo } = await ProcessedTrace.request(trace, { computedCache: new Map() });
  const documents = documentNavigationCount(trace.traceEvents, mainFrameInfo.frameId);
  // Several soft navigations without a document load are already reported by the package.
  return documents && documents + softNavigations > 1 ? MULTIPLE_NAVIGATION_WARNING : undefined;
}
