import { jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';

import type { MeasurementResult, UserFlowAuditDefinition } from '@app-speed/audit/user-flow/domain';
// Drizzle Kit evaluates feature schemas without Nx's TypeScript path resolver.
// eslint-disable-next-line @nx/enforce-module-boundaries
import { auditResultTable, auditTemplateTable } from '../../../../core/persistence/src/lib/schema';

/** A result as listed in its row. The content of a Lighthouse result is stored as records. */
export type StoredMeasurement = Extract<MeasurementResult, { type: 'trace' }> | { readonly type: 'lighthouse' };

export const userFlowAuditTemplateTable = pgTable('user_flow_audit_templates', {
  templateId: uuid('template_id')
    .primaryKey()
    .references(() => auditTemplateTable.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
  definition: jsonb('definition').$type<UserFlowAuditDefinition>().notNull(),
});

export const userFlowAuditResultTable = pgTable('user_flow_audit_results', {
  resultId: uuid('result_id')
    .primaryKey()
    .references(() => auditResultTable.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
  /** The Lighthouse result and report are large, so they are records. Null when the audit has no Lighthouse steps. */
  flowResultRecordKey: text('flow_result_record_key'),
  reportHtmlRecordKey: text('report_html_record_key'),
  /** The ordered results. Null in rows from before traces, which have one Lighthouse result. */
  results: jsonb('results').$type<ReadonlyArray<StoredMeasurement>>(),
});

export const userFlowAuditSchema = {
  userFlowAuditTemplates: userFlowAuditTemplateTable,
  userFlowAuditResults: userFlowAuditResultTable,
};
