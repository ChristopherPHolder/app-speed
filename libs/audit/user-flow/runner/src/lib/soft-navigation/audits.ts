import { softNavigationConfig, type SoftNavigationArtifact } from '@push-based/lighthouse-soft-navigation';
import type { Artifacts } from 'lighthouse';
import type AuditType from 'lighthouse/types/audit.js';
import type Config from 'lighthouse/types/config.js';
import Inp from 'lighthouse/core/audits/metrics/interaction-to-next-paint.js';

export const INP_AUDIT_ID = 'interaction-to-next-paint';

/** Whether Lighthouse measured the step as a soft navigation rather than as a page load. */
export function isSoftNavigation(artifacts: Artifacts): boolean {
  const { SoftNavigation } = artifacts as Artifacts & { SoftNavigation?: SoftNavigationArtifact };
  return Boolean(SoftNavigation);
}

/** Stock INP is limited to timespans. A soft navigation starts with an interaction, so it has one to report. */
class SoftNavigationInp extends Inp {
  static override get meta(): AuditType.Meta {
    const meta = Inp.meta;
    return {
      ...meta,
      supportedModes: ['timespan', 'navigation'],
      requiredArtifacts: [...meta.requiredArtifacts, 'GatherContext', 'SoftNavigation' as keyof Artifacts],
    };
  }
  static override async audit(artifacts: Artifacts, context: AuditType.Context): Promise<AuditType.Product> {
    if (artifacts.GatherContext.gatherMode === 'navigation' && !isSoftNavigation(artifacts)) {
      return { score: null, notApplicable: true };
    }
    return Inp.audit(artifacts, context);
  }
}

export function experimentalNavigationConfig(preset: Config): Config {
  const config = softNavigationConfig(preset);
  return {
    ...config,
    audits: config.audits?.map((audit) =>
      audit === `metrics/${INP_AUDIT_ID}` ? { implementation: SoftNavigationInp } : audit,
    ),
  };
}
