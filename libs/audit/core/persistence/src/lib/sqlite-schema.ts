import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, real, text, sqliteTable, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type { AuditKind, CronMetric, CronSettings } from '@app-speed/audit/core/domain';
import type { AuditSource } from './audit-record';
import type { CronAuditStatus, CronCheckStatus, CronPauseReason } from './cron-audit-record';

export const auditStatusValues = ['SCHEDULED', 'IN_PROGRESS', 'COMPLETE'] as const;
export type AuditStatus = (typeof auditStatusValues)[number];

export const auditResultStatusValues = ['SUCCESS', 'FAILURE'] as const;
export type AuditResultStatus = (typeof auditResultStatusValues)[number];

export const auditTemplateTable = sqliteTable('audit_templates', {
  id: text('id').primaryKey(),
  kind: text('kind').$type<AuditKind>().notNull(),
  title: text('title').notNull(),
  measurementTypes: text('measurement_types', { mode: 'json' })
    .$type<ReadonlyArray<string>>()
    .notNull()
    .default(['lighthouse']),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
});

/** An audit that repeats. Each execution is a check, and the runs of a check are its samples. */
export const cronAuditTable = sqliteTable(
  'cron_audits',
  {
    id: text('id').primaryKey(),
    // Without a foreign key, like the project of a run: results stay private after the project is deleted.
    projectId: text('project_id').notNull(),
    templateId: text('template_id')
      .notNull()
      .references(() => auditTemplateTable.id, { onDelete: 'restrict', onUpdate: 'cascade' }),
    createdBy: text('created_by').notNull(),
    // Its runs are attributed to the client that created it.
    source: text('source').$type<AuditSource>().notNull().default('portal'),
    clientId: text('client_id'),
    clientName: text('client_name'),
    intervalHours: integer('interval_hours').notNull(),
    samples: integer('samples').$type<CronSettings['samples']>().notNull(),
    pauseAfterFailures: integer('pause_after_failures').notNull(),
    status: text('status').$type<CronAuditStatus>().notNull().default('ACTIVE'),
    pauseReason: text('pause_reason').$type<CronPauseReason>(),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    nextDueAt: integer('next_due_at', { mode: 'timestamp_ms' }).notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
    deletedAt: integer('deleted_at', { mode: 'timestamp_ms' }),
  },
  (table) => [
    index('cron_audits_due_idx').on(table.status, table.nextDueAt),
    index('cron_audits_project_idx').on(table.projectId, table.createdAt, table.id),
  ],
);

export const cronAuditCheckTable = sqliteTable(
  'cron_audit_checks',
  {
    id: text('id').primaryKey(),
    cronAuditId: text('cron_audit_id')
      .notNull()
      .references(() => cronAuditTable.id, { onDelete: 'restrict', onUpdate: 'cascade' }),
    // The journey and number of samples when the check started. Both can change later.
    templateId: text('template_id')
      .notNull()
      .references(() => auditTemplateTable.id, { onDelete: 'restrict', onUpdate: 'cascade' }),
    samples: integer('samples').notNull(),
    dueAt: integer('due_at', { mode: 'timestamp_ms' }).notNull(),
    status: text('status').$type<CronCheckStatus>().notNull().default('RUNNING'),
    // Without a foreign key, because runs already reference their check.
    representativeRunId: text('representative_run_id'),
    lighthouseVersion: text('lighthouse_version'),
    chromeVersion: text('chrome_version'),
    startedAt: integer('started_at', { mode: 'timestamp_ms' }).notNull(),
    completedAt: integer('completed_at', { mode: 'timestamp_ms' }),
  },
  (table) => [
    uniqueIndex('cron_audit_checks_due_key').on(table.cronAuditId, table.dueAt),
    uniqueIndex('cron_audit_checks_running_key')
      .on(table.cronAuditId)
      .where(sql`${table.status} = 'RUNNING'`),
  ],
);

/** The values of a successful check. Charts read these and never the results of its runs. */
export const cronAuditMetricTable = sqliteTable(
  'cron_audit_metrics',
  {
    checkId: text('check_id')
      .notNull()
      .references(() => cronAuditCheckTable.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    stepIndex: integer('step_index').notNull(),
    stepName: text('step_name').notNull(),
    stepType: text('step_type').notNull(),
    metric: text('metric').$type<CronMetric>().notNull(),
    median: real('median').notNull(),
    min: real('min').notNull(),
    max: real('max').notNull(),
    sampleCount: integer('sample_count').notNull(),
  },
  (table) => [primaryKey({ columns: [table.checkId, table.stepIndex, table.metric] })],
);

export const auditRunTable = sqliteTable(
  'audit_runs',
  {
    id: text('id').primaryKey(),
    // Retained after project deletion: an orphaned private run must never become public.
    projectId: text('project_id'),
    createdBy: text('created_by'),
    shareToken: text('share_token'),
    source: text('source').$type<AuditSource>().notNull().default('portal'),
    clientId: text('client_id'),
    clientName: text('client_name'),
    templateId: text('template_id')
      .notNull()
      .references(() => auditTemplateTable.id, { onDelete: 'restrict', onUpdate: 'cascade' }),
    status: text('status').$type<AuditStatus>().notNull().default('SCHEDULED'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
    startedAt: integer('started_at', { mode: 'timestamp_ms' }),
    completedAt: integer('completed_at', { mode: 'timestamp_ms' }),
    durationMs: integer('duration_ms'),
    cronCheckId: text('cron_check_id').references(() => cronAuditCheckTable.id, {
      onDelete: 'restrict',
      onUpdate: 'cascade',
    }),
    sampleNumber: integer('sample_number'),
  },
  (table) => [
    uniqueIndex('audit_runs_cron_sample_key').on(table.cronCheckId, table.sampleNumber),
    index('audit_runs_scheduled_queue_idx').on(table.status, table.createdAt, table.id),
    index('audit_runs_project_history_idx').on(table.projectId, table.createdAt, table.id),
  ],
);

export const auditResultTable = sqliteTable(
  'audit_results',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => auditRunTable.id, { onDelete: 'restrict', onUpdate: 'cascade' }),
    status: text('status').$type<AuditResultStatus>().notNull(),
    error: text('error', { mode: 'json' }).$type<unknown>(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [uniqueIndex('audit_results_run_id_key').on(table.runId)],
);

export const sqliteRecordTable = sqliteTable('records', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

export const schema = {
  auditTemplates: auditTemplateTable,
  auditRuns: auditRunTable,
  auditResults: auditResultTable,
  cronAudits: cronAuditTable,
  cronAuditChecks: cronAuditCheckTable,
  cronAuditMetrics: cronAuditMetricTable,
  records: sqliteRecordTable,
};
