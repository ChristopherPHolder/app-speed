import { sql } from 'drizzle-orm';
import {
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { AuditKind, CronMetric, CronSettings } from '@app-speed/audit/core/domain';
import type { AuditSource } from './audit-record';
import type { CronAuditStatus, CronCheckStatus, CronPauseReason } from './cron-audit-record';

export const auditStatusValues = ['SCHEDULED', 'IN_PROGRESS', 'COMPLETE'] as const;
export type AuditStatus = (typeof auditStatusValues)[number];
export const auditStatusEnum = pgEnum('audit_status', auditStatusValues);

export const auditResultStatusValues = ['SUCCESS', 'FAILURE'] as const;
export type AuditResultStatus = (typeof auditResultStatusValues)[number];
export const auditResultStatusEnum = pgEnum('audit_result_status', auditResultStatusValues);

export const auditTemplateTable = pgTable('audit_templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: text('kind').$type<AuditKind>().notNull(),
  title: text('title').notNull(),
  // Derived from the audit when it is scheduled. The default covers audits from before this column, and an API that
  // still runs the previous version during a deployment.
  measurementTypes: jsonb('measurement_types').$type<ReadonlyArray<string>>().notNull().default(['lighthouse']),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** An audit that repeats. Each execution is a check, and the runs of a check are its samples. */
export const cronAuditTable = pgTable(
  'cron_audits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Without a foreign key, like the project of a run: results stay private after the project is deleted.
    projectId: text('project_id').notNull(),
    templateId: uuid('template_id')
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
    nextDueAt: timestamp('next_due_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    index('cron_audits_due_idx').on(table.status, table.nextDueAt),
    index('cron_audits_project_idx').on(table.projectId, table.createdAt, table.id),
  ],
);

export const cronAuditCheckTable = pgTable(
  'cron_audit_checks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    cronAuditId: uuid('cron_audit_id')
      .notNull()
      .references(() => cronAuditTable.id, { onDelete: 'restrict', onUpdate: 'cascade' }),
    // The journey and number of samples when the check started. Both can change later.
    templateId: uuid('template_id')
      .notNull()
      .references(() => auditTemplateTable.id, { onDelete: 'restrict', onUpdate: 'cascade' }),
    samples: integer('samples').notNull(),
    dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
    status: text('status').$type<CronCheckStatus>().notNull().default('RUNNING'),
    // Without a foreign key, because runs already reference their check.
    representativeRunId: uuid('representative_run_id'),
    lighthouseVersion: text('lighthouse_version'),
    chromeVersion: text('chrome_version'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('cron_audit_checks_due_key').on(table.cronAuditId, table.dueAt),
    uniqueIndex('cron_audit_checks_running_key')
      .on(table.cronAuditId)
      .where(sql`${table.status} = 'RUNNING'`),
  ],
);

/** The values of a successful check. Charts read these and never the results of its runs. */
export const cronAuditMetricTable = pgTable(
  'cron_audit_metrics',
  {
    checkId: uuid('check_id')
      .notNull()
      .references(() => cronAuditCheckTable.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    stepIndex: integer('step_index').notNull(),
    stepName: text('step_name').notNull(),
    stepType: text('step_type').notNull(),
    metric: text('metric').$type<CronMetric>().notNull(),
    median: doublePrecision('median').notNull(),
    min: doublePrecision('min').notNull(),
    max: doublePrecision('max').notNull(),
    sampleCount: integer('sample_count').notNull(),
  },
  (table) => [primaryKey({ columns: [table.checkId, table.stepIndex, table.metric] })],
);

export const auditRunTable = pgTable(
  'audit_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Retained after project deletion: an orphaned private run must never become public.
    projectId: text('project_id'),
    // Account that scheduled this run. Null for guests, and for runs from before this was recorded.
    createdBy: text('created_by'),
    // Lets anyone with the share link read this run's results. Null while the run is not shared.
    shareToken: text('share_token'),
    source: text('source').$type<AuditSource>().notNull().default('portal'),
    // OAuth client id and display name of the AI client that scheduled an `mcp` run.
    clientId: text('client_id'),
    clientName: text('client_name'),
    templateId: uuid('template_id')
      .notNull()
      .references(() => auditTemplateTable.id, { onDelete: 'restrict', onUpdate: 'cascade' }),
    status: auditStatusEnum('status').$type<AuditStatus>().notNull().default('SCHEDULED'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    durationMs: integer('duration_ms'),
    // Set for the samples of a Cron Audit.
    cronCheckId: uuid('cron_check_id').references(() => cronAuditCheckTable.id, {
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

export const auditResultTable = pgTable(
  'audit_results',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => auditRunTable.id, { onDelete: 'restrict', onUpdate: 'cascade' }),
    status: auditResultStatusEnum('status').$type<AuditResultStatus>().notNull(),
    error: jsonb('error').$type<unknown>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('audit_results_run_id_key').on(table.runId)],
);

export const schema = {
  auditTemplates: auditTemplateTable,
  auditRuns: auditRunTable,
  auditResults: auditResultTable,
  cronAudits: cronAuditTable,
  cronAuditChecks: cronAuditCheckTable,
  cronAuditMetrics: cronAuditMetricTable,
};
