import type { CronAudit, CronCheck, CronTrend } from './api/cron-audit-api.service';
import type { StatusTone } from '@app-speed/ui/status-chip';

type Unit = CronTrend['unit'];

export const formatMetric = (unit: Unit, value: number): string => {
  if (unit === 'score') return `${Math.round(value)}`;
  // Seconds keep two decimals, so that labels of one axis have the same length.
  if (unit === 'ms') return value < 1000 ? `${Math.round(value)} ms` : `${(value / 1000).toFixed(2)} s`;
  return value.toFixed(2);
};

/** A higher score is better, and a higher time or layout shift is worse. */
export const isImprovement = (unit: Unit, change: 'UP' | 'DOWN') => (unit === 'score') === (change === 'UP');

export const intervalLabel = (hours: number) => {
  if (hours === 1) return 'Every hour';
  if (hours % 24 !== 0) return `Every ${hours} hours`;
  return hours === 24 ? 'Every day' : `Every ${hours / 24} days`;
};

export const settingsLabel = ({ intervalHours, samples }: Pick<CronAudit, 'intervalHours' | 'samples'>) =>
  `${intervalLabel(intervalHours)} · ${samples} ${samples === 1 ? 'run' : 'runs'} per check`;

/** How long until `at`, rounded to what matters. */
export const untilLabel = (at: string, now: number) => {
  const minutes = Math.round((Date.parse(at) - now) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `in ${hours} h` : `in ${Math.round(hours / 24)} days`;
};

export interface StatusView {
  readonly label: string;
  readonly tone: StatusTone;
  readonly icon: string;
  readonly busy: boolean;
}

export const stateOf = ({ status, pauseReason, lastCheck, nextCheckAt }: CronAudit, now: number): StatusView => {
  if (status === 'PAUSED')
    return pauseReason === 'FAILURES'
      ? { label: 'Paused after failures', tone: 'error', icon: 'pause', busy: false }
      : { label: 'Paused', tone: 'neutral', icon: 'pause', busy: false };
  if (lastCheck?.status === 'RUNNING') return { label: 'Checking', tone: 'info', icon: 'sync', busy: true };
  const next = nextCheckAt === null ? '' : ` · next ${untilLabel(nextCheckAt, now)}`;
  return { label: `Active${next}`, tone: 'success', icon: 'autorenew', busy: false };
};

const CHECK_STATUS: Record<CronCheck['status'], StatusView> = {
  RUNNING: { label: 'Running', tone: 'info', icon: 'sync', busy: true },
  SUCCESS: { label: 'Succeeded', tone: 'success', icon: 'check', busy: false },
  FAILURE: { label: 'Failed', tone: 'error', icon: 'close', busy: false },
  CANCELLED: { label: 'Cancelled', tone: 'neutral', icon: 'block', busy: false },
};
export const checkStatusOf = ({ status }: CronCheck) => CHECK_STATUS[status];

const succeededRuns = ({ runs }: CronCheck) => runs.filter(({ resultStatus }) => resultStatus === 'SUCCESS').length;
export const runsLabel = (check: CronCheck) => `${succeededRuns(check)} of ${check.plannedRuns}`;

const STEP_TYPES: Readonly<Record<string, string>> = {
  navigation: 'page load',
  timespan: 'interaction',
  snapshot: 'page state',
};
export const stepLabel = ({ stepIndex, stepName, stepType }: StepIdentity) =>
  `${stepIndex + 1}. ${stepName} (${STEP_TYPES[stepType] ?? stepType})`;

export interface StepIdentity {
  readonly stepIndex: number;
  readonly stepName: string;
  readonly stepType: string;
}
