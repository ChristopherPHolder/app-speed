import { randomUUID } from 'node:crypto';
import { and, asc, count, desc, eq, gte, inArray, isNull, lt, lte, sql } from 'drizzle-orm';
import { Clock, Effect, Layer } from 'effect';

import { nextDueAt, type MetricSummary } from '@app-speed/audit/core/domain';

import type { CronCheckRecord, CronSampleRecord } from './cron-audit-record';
import { CronAuditRepo } from './cron-audit-repo';
import { DbClient, type DbClientDatabase } from './db';
import * as postgres from './schema';
import { SqliteDbClient } from './sqlite-db';
import * as sqlite from './sqlite-schema';

type Transaction = Parameters<Parameters<DbClientDatabase['transaction']>[0]>[0];
type CronTables = Pick<
  typeof postgres,
  | 'auditResultTable'
  | 'auditRunTable'
  | 'auditTemplateTable'
  | 'cronAuditCheckTable'
  | 'cronAuditMetricTable'
  | 'cronAuditTable'
>;

const HOUR_MS = 60 * 60 * 1000;

/**
 * One implementation for both databases, because the rules about concurrent dispatchers must not differ. Rows are
 * claimed with conditional updates, which both support. Transactions change a Cron Audit before its checks, so that two
 * of them never wait for each other.
 */
const makeRepo = (
  run: DbClient['Service']['run'],
  tables: CronTables,
  /** Lets one transaction at a time count and change the active Cron Audits of a project. */
  lockProject: (tx: Transaction, projectId: string) => Promise<unknown>,
): CronAuditRepo['Service'] => {
  const {
    auditResultTable: results,
    auditRunTable: runs,
    auditTemplateTable: templates,
    cronAuditCheckTable: checks,
    cronAuditMetricTable: metrics,
    cronAuditTable: cronAudits,
  } = tables;

  const now = Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms));
  const isLive = (id: string) => and(eq(cronAudits.id, id), isNull(cronAudits.deletedAt));

  const cronAuditColumns = {
    id: cronAudits.id,
    projectId: cronAudits.projectId,
    templateId: cronAudits.templateId,
    kind: templates.kind,
    title: templates.title,
    createdBy: cronAudits.createdBy,
    intervalHours: cronAudits.intervalHours,
    samples: cronAudits.samples,
    pauseAfterFailures: cronAudits.pauseAfterFailures,
    status: cronAudits.status,
    pauseReason: cronAudits.pauseReason,
    consecutiveFailures: cronAudits.consecutiveFailures,
    nextDueAt: cronAudits.nextDueAt,
    createdAt: cronAudits.createdAt,
  };
  const checkColumns = {
    id: checks.id,
    cronAuditId: checks.cronAuditId,
    templateId: checks.templateId,
    samples: checks.samples,
    dueAt: checks.dueAt,
    status: checks.status,
    representativeRunId: checks.representativeRunId,
    lighthouseVersion: checks.lighthouseVersion,
    chromeVersion: checks.chromeVersion,
    startedAt: checks.startedAt,
    completedAt: checks.completedAt,
  };

  const selectCronAudits = (client: DbClientDatabase | Transaction) =>
    client.select(cronAuditColumns).from(cronAudits).innerJoin(templates, eq(templates.id, cronAudits.templateId));

  const withSamples = async (client: DbClientDatabase, found: ReadonlyArray<CronCheckRecord>) => {
    if (found.length === 0) return [];
    const samples = await client
      .select({
        checkId: runs.cronCheckId,
        runId: runs.id,
        sampleNumber: runs.sampleNumber,
        status: runs.status,
        resultStatus: results.status,
        // The stored error can contain the partial results of the run, which are large.
        errorMessage: sql<string | null>`${results.error} ->> 'message'`,
        completedAt: runs.completedAt,
      })
      .from(runs)
      .leftJoin(results, eq(results.runId, runs.id))
      .where(
        inArray(
          runs.cronCheckId,
          found.map(({ id }) => id),
        ),
      )
      .orderBy(asc(runs.sampleNumber));
    return found.map((check) => ({
      ...check,
      runs: samples
        .filter(({ checkId }) => checkId === check.id)
        .map(({ checkId: _, sampleNumber, ...sample }): CronSampleRecord => ({
          ...sample,
          sampleNumber: sampleNumber ?? 0,
        })),
    }));
  };

  const activeCount = async (tx: Transaction, projectId: string) =>
    (
      await tx
        .select({ value: count() })
        .from(cronAudits)
        .where(and(eq(cronAudits.projectId, projectId), eq(cronAudits.status, 'ACTIVE'), isNull(cronAudits.deletedAt)))
    )[0].value;

  const cancelRunningCheck = (tx: Transaction, cronAuditId: string, at: Date) =>
    tx
      .update(checks)
      .set({ status: 'CANCELLED', completedAt: at })
      .where(and(eq(checks.cronAuditId, cronAuditId), eq(checks.status, 'RUNNING')));

  const insertSample = async (tx: Transaction, checkId: string, sampleNumber: number, at: Date) => {
    const [origin] = await tx
      .select({
        projectId: cronAudits.projectId,
        templateId: checks.templateId,
        createdBy: cronAudits.createdBy,
        source: cronAudits.source,
        clientId: cronAudits.clientId,
        clientName: cronAudits.clientName,
      })
      .from(checks)
      .innerJoin(cronAudits, eq(cronAudits.id, checks.cronAuditId))
      .where(eq(checks.id, checkId));
    if (!origin) return false;
    const queued = await tx
      .insert(runs)
      .values({
        ...origin,
        id: randomUUID(),
        status: 'SCHEDULED',
        cronCheckId: checkId,
        sampleNumber,
        createdAt: at,
        updatedAt: at,
      })
      .onConflictDoNothing()
      .returning({ id: runs.id });
    return queued.length > 0;
  };

  return {
    list: Effect.fn('db.cronAudit.list')((projectId) =>
      run((client) =>
        selectCronAudits(client)
          .where(and(eq(cronAudits.projectId, projectId), isNull(cronAudits.deletedAt)))
          .orderBy(desc(cronAudits.createdAt), desc(cronAudits.id)),
      ),
    ),

    get: Effect.fn('db.cronAudit.get')((id) =>
      run(async (client) => (await selectCronAudits(client).where(isLive(id)))[0] ?? null),
    ),

    create: Effect.fn('db.cronAudit.create')(function* ({ projectId, templateId, settings, origin }, activeLimit) {
      const at = yield* now;
      return yield* run((client) =>
        client.transaction(async (tx) => {
          await lockProject(tx, projectId);
          if ((await activeCount(tx, projectId)) >= activeLimit) return null;
          const id = randomUUID();
          await tx.insert(cronAudits).values({
            id,
            projectId,
            templateId,
            createdBy: origin.accountId,
            source: origin.source,
            clientId: origin.source === 'mcp' ? origin.clientId : null,
            clientName: origin.source === 'mcp' ? origin.clientName : null,
            ...settings,
            nextDueAt: at,
            createdAt: at,
            updatedAt: at,
          });
          return id;
        }),
      );
    }),

    update: Effect.fn('db.cronAudit.update')(function* (id, { settings, templateId }) {
      const at = yield* now;
      yield* run((client) =>
        client.transaction(async (tx) => {
          const [current] = await tx
            .update(cronAudits)
            .set({ updatedAt: at, ...(templateId ? { templateId } : {}) })
            .where(isLive(id))
            .returning();
          if (!current || !settings) return;
          // Another interval counts from the last check. A check that is due already stays due.
          const lastDueAt = new Date(current.nextDueAt.getTime() - current.intervalHours * HOUR_MS);
          const next = current.nextDueAt > at ? nextDueAt(lastDueAt, settings.intervalHours, at) : current.nextDueAt;
          await tx
            .update(cronAudits)
            .set({ ...settings, nextDueAt: next })
            .where(eq(cronAudits.id, id));
        }),
      );
    }),

    pause: Effect.fn('db.cronAudit.pause')(function* (id, reason) {
      const at = yield* now;
      yield* run((client) =>
        client.transaction(async (tx) => {
          const paused = await tx
            .update(cronAudits)
            .set({ status: 'PAUSED', pauseReason: reason, updatedAt: at })
            .where(and(isLive(id), eq(cronAudits.status, 'ACTIVE')))
            .returning({ id: cronAudits.id });
          if (paused.length > 0) await cancelRunningCheck(tx, id, at);
        }),
      );
    }),

    resume: Effect.fn('db.cronAudit.resume')(function* (id, activeLimit) {
      const at = yield* now;
      return yield* run((client) =>
        client.transaction(async (tx) => {
          const [found] = await tx.select({ projectId: cronAudits.projectId }).from(cronAudits).where(isLive(id));
          if (!found) return true;
          await lockProject(tx, found.projectId);
          const [current] = await tx.select({ status: cronAudits.status }).from(cronAudits).where(isLive(id));
          if (current?.status !== 'PAUSED') return true;
          if ((await activeCount(tx, found.projectId)) >= activeLimit) return false;
          await tx
            .update(cronAudits)
            .set({ status: 'ACTIVE', pauseReason: null, consecutiveFailures: 0, nextDueAt: at, updatedAt: at })
            .where(and(isLive(id), eq(cronAudits.status, 'PAUSED')));
          return true;
        }),
      );
    }),

    remove: Effect.fn('db.cronAudit.remove')(function* (id) {
      const at = yield* now;
      yield* run((client) =>
        client.transaction(async (tx) => {
          await tx.update(cronAudits).set({ deletedAt: at, updatedAt: at }).where(isLive(id));
          await cancelRunningCheck(tx, id, at);
        }),
      );
    }),

    listChecks: Effect.fn('db.cronAudit.listChecks')((id, { limit, before }) =>
      run(async (client) =>
        withSamples(
          client,
          await client
            .select(checkColumns)
            .from(checks)
            .where(and(eq(checks.cronAuditId, id), before ? lt(checks.dueAt, before) : undefined))
            .orderBy(desc(checks.dueAt))
            .limit(limit),
        ),
      ),
    ),

    listMetrics: Effect.fn('db.cronAudit.listMetrics')((id, { since, atLeast }) =>
      run(async (client) => {
        const newest = await client
          .select({ dueAt: checks.dueAt })
          .from(checks)
          .where(and(eq(checks.cronAuditId, id), eq(checks.status, 'SUCCESS')))
          .orderBy(desc(checks.dueAt))
          .limit(atLeast);
        const oldest = newest.at(-1)?.dueAt;
        const from = since && oldest ? (since < oldest ? since : oldest) : (since ?? oldest);
        if (!from) return [];
        const inRange = and(
          eq(checks.cronAuditId, id),
          inArray(checks.status, ['SUCCESS', 'FAILURE']),
          gte(checks.dueAt, from),
        );
        const completed = await client.select(checkColumns).from(checks).where(inRange).orderBy(asc(checks.dueAt));
        const values = await client
          .select({
            checkId: metrics.checkId,
            stepIndex: metrics.stepIndex,
            stepName: metrics.stepName,
            stepType: metrics.stepType,
            metric: metrics.metric,
            median: metrics.median,
            min: metrics.min,
            max: metrics.max,
            sampleCount: metrics.sampleCount,
          })
          .from(metrics)
          .innerJoin(checks, eq(checks.id, metrics.checkId))
          .where(inRange);
        const byCheck = new Map<string, MetricSummary[]>();
        for (const { checkId, ...summary } of values) {
          const summaries = byCheck.get(checkId);
          if (summaries) summaries.push(summary);
          else byCheck.set(checkId, [summary]);
        }
        return completed.map((check) => ({
          ...check,
          metrics: byCheck.get(check.id) ?? [],
        }));
      }),
    ),

    listDue: Effect.fn('db.cronAudit.listDue')(function* () {
      const at = yield* now;
      return yield* run((client) =>
        selectCronAudits(client)
          .where(and(eq(cronAudits.status, 'ACTIVE'), lte(cronAudits.nextDueAt, at), isNull(cronAudits.deletedAt)))
          .orderBy(asc(cronAudits.nextDueAt)),
      );
    }),

    startDueCheck: Effect.fn('db.cronAudit.startDueCheck')(function* (id) {
      const at = yield* now;
      return yield* run((client) =>
        client.transaction(async (tx) => {
          const [due] = await tx
            .select()
            .from(cronAudits)
            .where(and(isLive(id), eq(cronAudits.status, 'ACTIVE'), lte(cronAudits.nextDueAt, at)));
          if (!due) return false;
          // Moving the due time claims the slot: another dispatcher no longer finds the time it read.
          const claimed = await tx
            .update(cronAudits)
            .set({ nextDueAt: nextDueAt(due.nextDueAt, due.intervalHours, at), updatedAt: at })
            .where(and(isLive(id), eq(cronAudits.status, 'ACTIVE'), eq(cronAudits.nextDueAt, due.nextDueAt)))
            .returning({ templateId: cronAudits.templateId, samples: cronAudits.samples });
          if (claimed.length === 0) return false;
          const checkId = randomUUID();
          // Does nothing while the previous check is running.
          const started = await tx
            .insert(checks)
            .values({ ...claimed[0], id: checkId, cronAuditId: id, dueAt: due.nextDueAt, startedAt: at })
            .onConflictDoNothing()
            .returning({ id: checks.id });
          return started.length > 0 && (await insertSample(tx, checkId, 1, at));
        }),
      );
    }),

    listRunningChecks: Effect.fn('db.cronAudit.listRunningChecks')(() =>
      run(async (client) => {
        const running = await withSamples(
          client,
          await client.select(checkColumns).from(checks).where(eq(checks.status, 'RUNNING')).orderBy(asc(checks.dueAt)),
        );
        if (running.length === 0) return [];
        const owners = await selectCronAudits(client).where(
          inArray(
            cronAudits.id,
            running.map(({ cronAuditId }) => cronAuditId),
          ),
        );
        return running.flatMap((check) => {
          const cronAudit = owners.find(({ id }) => id === check.cronAuditId);
          return cronAudit ? [{ cronAudit, check }] : [];
        });
      }),
    ),

    queueSample: Effect.fn('db.cronAudit.queueSample')(function* (checkId, sampleNumber) {
      const at = yield* now;
      return yield* run((client) =>
        client.transaction(async (tx) => {
          // Changes nothing, but makes a pause at the same moment wait, so that it is never followed by a sample.
          const running = await tx
            .update(checks)
            .set({ status: 'RUNNING' })
            .where(and(eq(checks.id, checkId), eq(checks.status, 'RUNNING')))
            .returning({ id: checks.id });
          return running.length > 0 && (await insertSample(tx, checkId, sampleNumber, at));
        }),
      );
    }),

    completeCheck: Effect.fn('db.cronAudit.completeCheck')(function* (checkId, outcome) {
      const at = yield* now;
      return yield* run((client) =>
        client.transaction(async (tx) => {
          const [check] = await tx
            .select({ cronAuditId: checks.cronAuditId })
            .from(checks)
            .where(and(eq(checks.id, checkId), eq(checks.status, 'RUNNING')));
          if (!check) return false;
          const [cronAudit] = await tx
            .update(cronAudits)
            .set({ updatedAt: at })
            .where(eq(cronAudits.id, check.cronAuditId))
            .returning();
          const completed = await tx
            .update(checks)
            .set({
              status: outcome.status,
              completedAt: at,
              ...(outcome.status === 'SUCCESS'
                ? {
                    representativeRunId: outcome.representativeRunId,
                    lighthouseVersion: outcome.lighthouseVersion,
                    chromeVersion: outcome.chromeVersion,
                  }
                : {}),
            })
            .where(and(eq(checks.id, checkId), eq(checks.status, 'RUNNING')))
            .returning({ id: checks.id });
          if (completed.length === 0) return false;
          if (outcome.status === 'SUCCESS' && outcome.metrics.length > 0)
            await tx.insert(metrics).values(outcome.metrics.map((summary) => ({ ...summary, checkId })));

          const failures = outcome.status === 'SUCCESS' ? 0 : cronAudit.consecutiveFailures + 1;
          const pauses = failures >= cronAudit.pauseAfterFailures && cronAudit.status === 'ACTIVE';
          await tx
            .update(cronAudits)
            .set({
              consecutiveFailures: failures,
              ...(pauses ? { status: 'PAUSED' as const, pauseReason: 'FAILURES' as const } : {}),
            })
            .where(eq(cronAudits.id, check.cronAuditId));
          return true;
        }),
      );
    }),
  };
};

export const CronAuditRepoLive = Layer.effect(CronAuditRepo)(
  Effect.map(DbClient, ({ run }) =>
    makeRepo(run, postgres, (tx, projectId) =>
      tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`cron_audits:${projectId}`}, 0))`),
    ),
  ),
);

export const SqliteCronAuditRepoLive = Layer.effect(CronAuditRepo)(
  Effect.map(SqliteDbClient, ({ run }) =>
    makeRepo(
      // Drizzle types the two databases separately, but every query above exists in both with the same meaning.
      run as unknown as DbClient['Service']['run'],
      sqlite as unknown as CronTables,
      // Write transactions in SQLite already run one at a time.
      () => Promise.resolve(),
    ),
  ),
);
