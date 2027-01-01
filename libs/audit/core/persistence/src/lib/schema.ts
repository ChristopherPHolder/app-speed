import { index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { AuditKind } from '@app-speed/audit/core/domain';
import type { AuditSource } from './audit-record';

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
  },
  (table) => [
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
};
