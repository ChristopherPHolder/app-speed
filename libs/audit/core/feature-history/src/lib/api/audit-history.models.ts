export type AuditRunStatus = 'SCHEDULED' | 'IN_PROGRESS' | 'COMPLETE';
export type AuditResultStatus = 'SUCCESS' | 'FAILURE';

export interface AuditRunSummary {
  kind: string;
  auditId: string;
  title: string;
  /** Absent from older API responses. */
  measurementTypes?: ReadonlyArray<string>;
  /** `mcp` when an AI client scheduled the audit; absent from older API responses. */
  source?: 'portal' | 'mcp';
  clientName?: string | null;
  /** Set for a run of a Cron Audit; absent from older API responses. */
  cronAuditId?: string | null;
  status: AuditRunStatus;
  resultStatus: AuditResultStatus | null;
  queuePosition: number | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
}

export interface AuditHistoryPage {
  items: ReadonlyArray<AuditRunSummary>;
  nextCursor: string | null;
  limit: number;
}

export interface ListAuditHistoryParams {
  search?: string;
  outcome?: AuditResultStatus;
  measurementType?: string;
  includeCronAudits?: boolean;
  limit?: number;
  cursor?: string | null;
  status?: ReadonlyArray<AuditRunStatus>;
}

export type AuditHistoryResultRoute = (run: AuditRunSummary) => ReadonlyArray<string>;

export interface AuditHistoryRouteConfig {
  endpoint: string;
  resultRoute: AuditHistoryResultRoute;
}

export const DEFAULT_AUDIT_RUN_FILTER: ReadonlyArray<AuditRunStatus> = ['SCHEDULED', 'IN_PROGRESS', 'COMPLETE'];
