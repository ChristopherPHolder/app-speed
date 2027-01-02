import type { CronAudit, CronAuditDetail, CronCheck, CronSeries, CronSeriesPoint } from '../api/cron-audit-api.service';

const HOUR = 3_600_000;
/** The time at which the examples take place. */
export const NOW = new Date(2026, 8, 14, 10, 0).getTime();
const at = (hours: number) => new Date(NOW - hours * HOUR).toISOString();
const uuid = (group: number, index: number) =>
  `${`${group}`.padStart(8, '0')}-0000-4000-8000-${`${index}`.padStart(12, '0')}` as CronCheck['runs'][number]['auditId'];

const steps = [
  { stepIndex: 0, stepName: 'Open shop', stepType: 'navigation' },
  { stepIndex: 1, stepName: 'Open product', stepType: 'timespan' },
  { stepIndex: 2, stepName: 'Cart', stepType: 'snapshot' },
];

export const check = (index: number, status: CronCheck['status'] = 'SUCCESS', planned = 3): CronCheck => {
  const results = {
    SUCCESS: Array.from({ length: planned }, () => 'SUCCESS' as const),
    FAILURE: ['FAILURE', 'FAILURE'] as const,
    RUNNING: ['SUCCESS', null] as const,
    CANCELLED: ['SUCCESS'] as const,
  }[status];
  return {
    checkId: `check-${index}`,
    dueAt: at(4 + index * 6),
    completedAt: status === 'RUNNING' ? null : at(4 + index * 6 - 0.1),
    status,
    plannedRuns: planned,
    runs: results.map((resultStatus, run) => ({
      auditId: uuid(index, run),
      status: resultStatus === null ? ('IN_PROGRESS' as const) : ('COMPLETE' as const),
      resultStatus,
      errorMessage: resultStatus === 'FAILURE' ? 'Step 4 (click): no element matches button[data-testid="buy"].' : null,
    })),
    representativeAuditId: status === 'SUCCESS' ? uuid(index, 1) : null,
  };
};

export const cronAudit: CronAudit = {
  cronAuditId: uuid(99, 1),
  title: 'Checkout journey',
  kind: 'user-flow' as CronAudit['kind'],
  intervalHours: 6,
  samples: 3,
  pauseAfterFailures: 3,
  status: 'ACTIVE',
  pauseReason: null,
  consecutiveFailures: 0,
  nextCheckAt: at(-2),
  createdAt: at(24 * 7),
  lastCheck: check(0),
  changes: [{ ...steps[1], metric: 'interaction-to-next-paint', direction: 'UP' }],
  canManage: true,
};

export const pausedCronAudit: CronAudit = {
  ...cronAudit,
  cronAuditId: uuid(99, 2),
  title: 'Search for a product and filter the results',
  status: 'PAUSED',
  pauseReason: 'FAILURES',
  consecutiveFailures: 3,
  nextCheckAt: null,
  lastCheck: check(3, 'FAILURE'),
  changes: [],
};

export const cronAudits: ReadonlyArray<CronAudit> = [
  cronAudit,
  {
    ...cronAudit,
    cronAuditId: uuid(99, 3),
    title: 'Home page',
    intervalHours: 24,
    samples: 5,
    nextCheckAt: at(-17),
    lastCheck: check(1, 'SUCCESS', 5),
    changes: [{ ...steps[0], metric: 'performance', direction: 'UP' }],
  },
  {
    ...cronAudit,
    cronAuditId: uuid(99, 4),
    title: 'Sign in',
    intervalHours: 1,
    lastCheck: { ...check(0, 'RUNNING'), dueAt: at(0) },
    changes: [],
  },
  pausedCronAudit,
];

export const detailOf = (audit: CronAudit): CronAuditDetail => ({ ...audit, device: 'mobile', steps });

const INP = [
  112,
  118,
  109,
  115,
  121,
  113,
  117,
  110,
  116,
  119,
  112,
  114,
  108,
  118,
  null,
  115,
  111,
  120,
  114,
  117,
  113,
  116,
  110,
  118,
  115,
  112,
  181,
  188,
];
const value = (median: number, spread: number, index: number) => ({
  median,
  min: median - spread * (0.3 + ((index * 7) % 9) / 9),
  max: median + spread * (0.3 + ((index * 5) % 11) / 11),
  sampleCount: 3,
});

export const points: ReadonlyArray<CronSeriesPoint> = INP.map((inp, index): CronSeriesPoint => {
  const age = INP.length - 1 - index;
  return {
    checkId: `check-${age}`,
    dueAt: at(4 + age * 6),
    status: inp === null ? 'FAILURE' : 'SUCCESS',
    representativeAuditId: inp === null ? null : uuid(age, 1),
    lighthouseVersion: inp === null ? null : index < 13 ? '13.4.1' : '13.6.0',
    chromeVersion: inp === null ? null : '152.0.7000.1',
    journeyId: 'journey-1',
    values:
      inp === null
        ? {}
        : {
            performance: value(71 + ((index * 3) % 4) - 1, 2, index),
            'interaction-to-next-paint': value(inp, 12, index),
            'cumulative-layout-shift': value(0.22 + ((index * 3) % 5) / 200, 0.01, index),
            'total-blocking-time': value(139 + ((index * 17) % 23), 20, index),
          },
  };
});

export const series: CronSeries = {
  step: steps[1],
  points,
  trends: [
    {
      metric: 'performance',
      label: 'Performance',
      unit: 'score',
      usualRange: { low: 67, high: 75 },
      change: null,
      earlierChecks: 12,
    },
    {
      metric: 'interaction-to-next-paint',
      label: 'INP',
      unit: 'ms',
      usualRange: { low: 65, high: 165 },
      change: 'UP',
      earlierChecks: 12,
    },
    {
      metric: 'cumulative-layout-shift',
      label: 'CLS',
      unit: 'unitless',
      usualRange: { low: 0.2, high: 0.26 },
      change: null,
      earlierChecks: 12,
    },
    {
      metric: 'total-blocking-time',
      label: 'TBT',
      unit: 'ms',
      usualRange: { low: 90, high: 210 },
      change: null,
      earlierChecks: 12,
    },
  ],
};
