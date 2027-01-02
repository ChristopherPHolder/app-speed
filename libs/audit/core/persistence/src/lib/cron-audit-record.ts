import type { AuditKind, CronSettings, MetricSummary } from '@app-speed/audit/core/domain';

import type { AuditOrigin, AuditResultStatus, AuditStatus } from './audit-record';

export type CronAuditStatus = 'ACTIVE' | 'PAUSED';
export type CronPauseReason = 'USER' | 'FAILURES' | 'PROJECT_DELETED';
/** `CANCELLED` checks were interrupted because their Cron Audit was paused or deleted. They are not failures. */
export type CronCheckStatus = 'RUNNING' | 'SUCCESS' | 'FAILURE' | 'CANCELLED';

export interface CronAuditRecord extends CronSettings {
  readonly id: string;
  readonly projectId: string;
  readonly templateId: string;
  readonly kind: AuditKind;
  /** The title of its journey. */
  readonly title: string;
  readonly createdBy: string;
  readonly status: CronAuditStatus;
  readonly pauseReason: CronPauseReason | null;
  readonly consecutiveFailures: number;
  /** When the next check starts. Meaningless while paused. */
  readonly nextDueAt: Date;
  readonly createdAt: Date;
}

export interface CronSampleRecord {
  readonly runId: string;
  readonly sampleNumber: number;
  readonly status: AuditStatus;
  readonly resultStatus: AuditResultStatus | null;
  readonly errorMessage: string | null;
  readonly completedAt: Date | null;
}

export interface CronCheckRecord {
  readonly id: string;
  readonly cronAuditId: string;
  readonly templateId: string;
  /** Planned samples. */
  readonly samples: number;
  readonly dueAt: Date;
  readonly status: CronCheckStatus;
  readonly representativeRunId: string | null;
  readonly lighthouseVersion: string | null;
  readonly chromeVersion: string | null;
  readonly startedAt: Date;
  readonly completedAt: Date | null;
}

export interface CronCheckWithSamples extends CronCheckRecord {
  readonly runs: ReadonlyArray<CronSampleRecord>;
}

export interface CronCheckWithMetrics extends CronCheckRecord {
  readonly metrics: ReadonlyArray<MetricSummary>;
}

export interface NewCronAudit {
  readonly projectId: string;
  readonly templateId: string;
  readonly settings: CronSettings;
  readonly origin: AuditOrigin & { readonly accountId: string };
}

export type CronCheckOutcome =
  | {
      readonly status: 'SUCCESS';
      readonly metrics: ReadonlyArray<MetricSummary>;
      readonly representativeRunId: string;
      readonly lighthouseVersion: string | null;
      readonly chromeVersion: string | null;
    }
  | { readonly status: 'FAILURE' };
