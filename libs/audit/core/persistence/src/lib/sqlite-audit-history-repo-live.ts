import { and, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { Effect, Layer, Schema } from 'effect';

import type { AuditKind } from '@app-speed/audit/core/domain';

import { AuditHistoryRepo } from './audit-history-repo';
import { AuditRepo } from './audit-repo';
import {
  decodeAuditRunSummaryRecord,
  AuditRunIdSchema,
  type AuditRunListCursor,
  type AuditStatus,
} from './audit-record';
import { SqliteDbClient } from './sqlite-db';
import { auditResultTable, auditRunTable, auditTemplateTable, cronAuditCheckTable } from './sqlite-schema';

const listRunsPage = Effect.fn('db.auditHistory.listPage')(function* (params: {
  projectId?: string | null;
  search?: string | null;
  outcome?: 'SUCCESS' | 'FAILURE' | null;
  measurementType?: string | null;
  includeCronAudits?: boolean;
  limit: number;
  cursor: AuditRunListCursor | null;
  status: ReadonlyArray<AuditStatus> | null;
  kind: AuditKind | null;
}) {
  const db = yield* SqliteDbClient;
  const auditRepo = yield* AuditRepo;
  const limit = Math.max(1, Math.min(params.limit, 100));
  const search = params.search?.trim();
  const filters = [
    params.projectId ? eq(auditRunTable.projectId, params.projectId) : isNull(auditRunTable.projectId),
    params.includeCronAudits ? undefined : isNull(auditRunTable.cronCheckId),
    search
      ? or(
          sql`instr(lower(${auditTemplateTable.title}), lower(${search})) > 0`,
          sql`instr(lower(cast(${auditRunTable.id} as text)), lower(${search})) > 0`,
        )
      : undefined,
    params.outcome ? and(eq(auditRunTable.status, 'COMPLETE'), eq(auditResultTable.status, params.outcome)) : undefined,
    params.measurementType
      ? sql`exists (select 1 from json_each(${auditTemplateTable.measurementTypes}) where value = ${params.measurementType})`
      : undefined,
    params.status && params.status.length > 0 ? inArray(auditRunTable.status, params.status) : undefined,
    params.kind ? eq(auditTemplateTable.kind, params.kind) : undefined,
    params.cursor
      ? or(
          lt(auditRunTable.createdAt, new Date(params.cursor.createdAtMs)),
          and(eq(auditRunTable.createdAt, new Date(params.cursor.createdAtMs)), lt(auditRunTable.id, params.cursor.id)),
        )
      : undefined,
  ].filter((filter) => filter !== undefined);
  const whereClause = filters.length > 0 ? and(...filters) : undefined;

  const rows = yield* db.run((client) => {
    const query = client
      .select({
        id: auditRunTable.id,
        kind: auditTemplateTable.kind,
        title: auditTemplateTable.title,
        measurementTypes: auditTemplateTable.measurementTypes,
        cronAuditId: cronAuditCheckTable.cronAuditId,
        source: auditRunTable.source,
        clientName: auditRunTable.clientName,
        status: auditRunTable.status,
        resultStatus: auditResultTable.status,
        createdAt: auditRunTable.createdAt,
        startedAt: auditRunTable.startedAt,
        completedAt: auditRunTable.completedAt,
        durationMs: auditRunTable.durationMs,
      })
      .from(auditRunTable)
      .innerJoin(auditTemplateTable, eq(auditTemplateTable.id, auditRunTable.templateId))
      .leftJoin(cronAuditCheckTable, eq(cronAuditCheckTable.id, auditRunTable.cronCheckId))
      .leftJoin(auditResultTable, eq(auditResultTable.runId, auditRunTable.id))
      .orderBy(desc(auditRunTable.createdAt), desc(auditRunTable.id))
      .limit(limit + 1);

    return whereClause ? query.where(whereClause) : query;
  });

  const pageRows = rows.slice(0, limit);
  const items = yield* Effect.forEach(pageRows, (row) =>
    Effect.gen(function* () {
      const queuePosition =
        row.status === 'SCHEDULED'
          ? yield* auditRepo.getQueuePosition(yield* Schema.decodeUnknownEffect(AuditRunIdSchema)(row.id))
          : null;
      return yield* decodeAuditRunSummaryRecord({
        ...row,
        resultStatus: row.resultStatus ?? null,
        queuePosition: row.status === 'SCHEDULED' ? (queuePosition ?? 0) : null,
      });
    }),
  );

  const hasMore = rows.length > limit;
  const last = pageRows.at(-1);
  return {
    items,
    nextCursor: hasMore && last ? { createdAtMs: last.createdAt.getTime(), id: last.id } : null,
  };
});

export const SqliteAuditHistoryRepoLive = Layer.effect(AuditHistoryRepo)(
  Effect.gen(function* () {
    const db = yield* SqliteDbClient;
    const auditRepo = yield* AuditRepo;
    return {
      listRunsPage: (params: {
        projectId?: string | null;
        search?: string | null;
        outcome?: 'SUCCESS' | 'FAILURE' | null;
        measurementType?: string | null;
        includeCronAudits?: boolean;
        limit: number;
        cursor: AuditRunListCursor | null;
        status: ReadonlyArray<AuditStatus> | null;
        kind: AuditKind | null;
      }) =>
        listRunsPage(params).pipe(
          Effect.provideService(SqliteDbClient, db),
          Effect.provideService(AuditRepo, auditRepo),
        ),
    };
  }),
);
