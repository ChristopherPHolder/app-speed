import { Clock, Config, Effect, Option, Schema } from 'effect';

import {
  CronAuditNotFound,
  CronAuditRejected,
  CronAuditUnavailable,
  type CRON_SERIES_DAYS,
  type CronAuditDetailSchema,
  type CronAuditSchema,
  type CronChecksPageSchema,
  type CronSeriesSchema,
  type CronStepSchema,
} from '@app-speed/audit/core/api-contract';
import {
  AuditDefinitionBaseSchema,
  CRON_METRICS,
  cronMetrics,
  metricTrend,
  TREND_CHECKS,
  type CronMetric,
  type CronSettings,
} from '@app-speed/audit/core/domain';
import {
  AuditRepo,
  AuditRunIdSchema,
  AuditTemplateIdSchema,
  CronAuditRepo,
  type AuditOrigin,
  type CronAuditRecord,
  type CronCheckWithMetrics,
  type CronCheckWithSamples,
} from '@app-speed/audit/core/persistence';

import { canManage, type AuditAccess } from '../audit/scope.js';
import { InstalledAuditFeatures } from '../runner/InstalledAuditFeatures.js';

// The use cases behind both the HTTP API and the MCP tools. They only differ in how they authenticate and answer.

const activeLimitConfig = Config.Int('CRON_AUDIT_ACTIVE_LIMIT').pipe(Config.withDefault(10), Effect.orDie);
const CHECKS_PER_PAGE = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

type CronStep = typeof CronStepSchema.Type;

const isId = Schema.is(Schema.String.check(Schema.isUUID()));
const toAuditId = Schema.decodeSync(AuditRunIdSchema);
const decodeDevice = Schema.decodeUnknownOption(Schema.Struct({ device: AuditDefinitionBaseSchema.fields.device }));

const unavailable = () => new CronAuditUnavailable({ message: 'Cron Audits are unavailable. Please try again.' });
const notFound = () => new CronAuditNotFound({ message: 'This Cron Audit does not exist in this project.' });
const limitReached = (limit: number) =>
  new CronAuditRejected({
    message: `This project already has ${limit} active Cron Audits. Pause or delete one first.`,
  });

const requireProject = (access: AuditAccess | null) =>
  access === null
    ? Effect.fail(new CronAuditRejected({ message: 'Cron Audits need a project. Public View has none.' }))
    : Effect.succeed(access);

const requireCronAudit = Effect.fnUntraced(function* (access: AuditAccess | null, id: string) {
  const { projectId } = yield* requireProject(access);
  const repo = yield* CronAuditRepo;
  const cronAudit = isId(id) ? yield* repo.get(id).pipe(Effect.mapError(unavailable)) : null;
  // An ID alone never gives access.
  if (cronAudit === null || cronAudit.projectId !== projectId) return yield* notFound();
  return cronAudit;
});

const requireManaged = Effect.fnUntraced(function* (access: AuditAccess | null, id: string) {
  const cronAudit = yield* requireCronAudit(access, id);
  if (!canManage(cronAudit, access))
    return yield* new CronAuditRejected({
      message: 'Only workspace admins and the creator of this Cron Audit can change it.',
    });
  return cronAudit;
});

/** The journey of an audit that is known to work and has values to chart. */
const requireRepeatable = Effect.fnUntraced(function* (access: AuditAccess, auditId: string) {
  const audits = yield* AuditRepo;
  const features = yield* InstalledAuditFeatures;
  const run = isId(auditId) ? yield* audits.getRunById(toAuditId(auditId)).pipe(Effect.mapError(unavailable)) : null;
  if (run === null || run.projectId !== access.projectId)
    return yield* new CronAuditRejected({ message: 'This audit does not exist in this project.' });
  const result = yield* audits.getResultByRunId(run.id).pipe(Effect.mapError(unavailable));
  if (result?.status !== 'SUCCESS')
    return yield* new CronAuditRejected({
      message:
        'Only an audit that succeeded can be repeated. Run it again first, so that its journey is known to work.',
    });
  const { values } = yield* features
    .getMetrics(run.kind, run.id)
    .pipe(Effect.mapError(() => new CronAuditRejected({ message: 'The result of this audit can no longer be read.' })));
  if (values.length === 0)
    return yield* new CronAuditRejected({
      message: 'This audit has no Lighthouse metrics to chart. Chrome traces alone cannot be repeated.',
    });
  return run.templateId;
});

const toCheck = (check: CronCheckWithSamples) => ({
  checkId: check.id,
  dueAt: check.dueAt.toISOString(),
  completedAt: check.completedAt?.toISOString() ?? null,
  status: check.status,
  plannedRuns: check.samples,
  runs: check.runs.map(({ runId, status, resultStatus, errorMessage }) => ({
    auditId: toAuditId(runId),
    status,
    resultStatus,
    errorMessage,
  })),
  representativeAuditId: check.representativeRunId === null ? null : toAuditId(check.representativeRunId),
});

const valueOf = (check: CronCheckWithMetrics, step: CronStep, metric: CronMetric) =>
  check.metrics.find(
    (value) => value.stepIndex === step.stepIndex && value.stepName === step.stepName && value.metric === metric,
  );

const baselineOf = ({ templateId, lighthouseVersion, chromeVersion }: CronCheckWithMetrics) =>
  [templateId, lighthouseVersion, chromeVersion?.split('.')[0]].join('|');

/** The steps of the current journey. They are known once it has been checked successfully. */
const stepsOf = (checks: ReadonlyArray<CronCheckWithMetrics>): ReadonlyArray<CronStep> => {
  const latest = checks.findLast(({ status }) => status === 'SUCCESS')?.metrics ?? [];
  const steps = new Map(
    latest.map(({ stepIndex, stepName, stepType }) => [stepIndex, { stepIndex, stepName, stepType }]),
  );
  return [...steps.values()].sort((a, b) => a.stepIndex - b.stepIndex);
};

const trendsOf = (checks: ReadonlyArray<CronCheckWithMetrics>, step: CronStep) =>
  cronMetrics
    .filter((metric) => checks.some((check) => valueOf(check, step, metric)))
    .map((metric) => {
      const { range, change, earlierChecks } = metricTrend(
        metric,
        checks.map((check) => ({ value: valueOf(check, step, metric)?.median ?? null, baseline: baselineOf(check) })),
      );
      return { metric, ...CRON_METRICS[metric], usualRange: range, change, earlierChecks };
    });

const describe = Effect.fnUntraced(function* (cronAudit: CronAuditRecord, access: AuditAccess | null) {
  const repo = yield* CronAuditRepo;
  const [lastCheck] = yield* repo.listChecks(cronAudit.id, { limit: 1, before: null });
  const checks = yield* repo.listMetrics(cronAudit.id, { since: null, atLeast: TREND_CHECKS });
  const steps = stepsOf(checks);
  const summary: typeof CronAuditSchema.Type = {
    cronAuditId: cronAudit.id,
    title: cronAudit.title,
    kind: cronAudit.kind,
    intervalHours: cronAudit.intervalHours,
    samples: cronAudit.samples,
    pauseAfterFailures: cronAudit.pauseAfterFailures,
    status: cronAudit.status,
    pauseReason: cronAudit.pauseReason,
    consecutiveFailures: cronAudit.consecutiveFailures,
    nextCheckAt: cronAudit.status === 'ACTIVE' ? cronAudit.nextDueAt.toISOString() : null,
    createdAt: cronAudit.createdAt.toISOString(),
    lastCheck: lastCheck ? toCheck(lastCheck) : null,
    changes: steps.flatMap((step) =>
      trendsOf(checks, step).flatMap(({ metric, change }) => (change ? [{ ...step, metric, direction: change }] : [])),
    ),
    canManage: canManage(cronAudit, access),
  };
  return { summary, steps };
}, Effect.mapError(unavailable));

export const listCronAudits = Effect.fn('cronAudits.list')(function* (access: AuditAccess | null) {
  const { projectId } = yield* requireProject(access);
  const repo = yield* CronAuditRepo;
  const cronAudits = yield* repo.list(projectId).pipe(Effect.mapError(unavailable));
  return yield* Effect.forEach(
    cronAudits,
    (cronAudit) => Effect.map(describe(cronAudit, access), ({ summary }) => summary),
    { concurrency: 5 },
  );
});

export const getCronAudit = Effect.fn('cronAudits.get')(function* (access: AuditAccess | null, id: string) {
  const cronAudit = yield* requireCronAudit(access, id);
  const features = yield* InstalledAuditFeatures;
  const { summary, steps } = yield* describe(cronAudit, access);
  const definition = yield* Schema.decodeEffect(AuditTemplateIdSchema)(cronAudit.templateId).pipe(
    Effect.flatMap((templateId) => features.getDefinition(cronAudit.kind, templateId)),
    Effect.mapError(unavailable),
  );
  const device = Option.match(decodeDevice(definition), { onNone: () => null, onSome: ({ device }) => device });
  return { ...summary, device, steps } satisfies typeof CronAuditDetailSchema.Type;
});

export const createCronAudit = Effect.fn('cronAudits.create')(function* (
  access: AuditAccess | null,
  input: { readonly auditId: string; readonly settings: CronSettings; readonly origin: AuditOrigin },
) {
  const project = yield* requireProject(access);
  const templateId = yield* requireRepeatable(project, input.auditId);
  const repo = yield* CronAuditRepo;
  const limit = yield* activeLimitConfig;
  const cronAuditId = yield* repo
    .create(
      {
        projectId: project.projectId,
        templateId,
        settings: input.settings,
        origin: { ...input.origin, accountId: project.accountId },
      },
      limit,
    )
    .pipe(Effect.mapError(unavailable));
  return cronAuditId === null ? yield* limitReached(limit) : { cronAuditId };
});

export const updateCronAudit = Effect.fn('cronAudits.update')(function* (
  access: AuditAccess | null,
  id: string,
  changes: { readonly auditId?: string | undefined; readonly settings?: Partial<CronSettings> | undefined },
) {
  const { intervalHours, samples, pauseAfterFailures } = yield* requireManaged(access, id);
  const project = yield* requireProject(access);
  const templateId = changes.auditId === undefined ? undefined : yield* requireRepeatable(project, changes.auditId);
  const repo = yield* CronAuditRepo;
  yield* repo
    .update(id, {
      ...(templateId ? { templateId } : {}),
      ...(changes.settings ? { settings: { intervalHours, samples, pauseAfterFailures, ...changes.settings } } : {}),
    })
    .pipe(Effect.mapError(unavailable));
});

export const pauseCronAudit = Effect.fn('cronAudits.pause')(function* (access: AuditAccess | null, id: string) {
  yield* requireManaged(access, id);
  const repo = yield* CronAuditRepo;
  yield* repo.pause(id, 'USER').pipe(Effect.mapError(unavailable));
});

export const resumeCronAudit = Effect.fn('cronAudits.resume')(function* (access: AuditAccess | null, id: string) {
  yield* requireManaged(access, id);
  const repo = yield* CronAuditRepo;
  const limit = yield* activeLimitConfig;
  if (!(yield* repo.resume(id, limit).pipe(Effect.mapError(unavailable)))) return yield* limitReached(limit);
});

export const deleteCronAudit = Effect.fn('cronAudits.delete')(function* (access: AuditAccess | null, id: string) {
  yield* requireManaged(access, id);
  const repo = yield* CronAuditRepo;
  yield* repo.remove(id).pipe(Effect.mapError(unavailable));
});

export const getCronAuditSeries = Effect.fn('cronAudits.series')(function* (
  access: AuditAccess | null,
  id: string,
  query: {
    readonly step?: number | undefined;
    readonly days?: (typeof CRON_SERIES_DAYS)[number] | undefined;
  },
) {
  yield* requireCronAudit(access, id);
  const repo = yield* CronAuditRepo;
  const since = new Date((yield* Clock.currentTimeMillis) - (query.days ?? 30) * DAY_MS);
  const checks = yield* repo.listMetrics(id, { since, atLeast: TREND_CHECKS }).pipe(Effect.mapError(unavailable));
  const steps = stepsOf(checks);
  const step = query.step === undefined ? steps[0] : steps.find(({ stepIndex }) => stepIndex === query.step);
  if (!step)
    return yield* new CronAuditRejected({
      message:
        steps.length === 0
          ? 'There are no values yet. They appear when the first check has succeeded.'
          : `There is no measured step ${query.step}. The steps are ${steps.map((s) => s.stepIndex).join(', ')}.`,
    });
  return {
    step,
    points: checks
      .filter(({ dueAt }) => dueAt >= since)
      .map((check) => ({
        checkId: check.id,
        dueAt: check.dueAt.toISOString(),
        status: check.status === 'SUCCESS' ? ('SUCCESS' as const) : ('FAILURE' as const),
        representativeAuditId: check.representativeRunId === null ? null : toAuditId(check.representativeRunId),
        lighthouseVersion: check.lighthouseVersion,
        chromeVersion: check.chromeVersion,
        journeyId: check.templateId,
        values: Object.fromEntries(
          cronMetrics.flatMap((metric) => {
            const value = valueOf(check, step, metric);
            if (!value) return [];
            const { median, min, max, sampleCount } = value;
            return [[metric, { median, min, max, sampleCount }]];
          }),
        ),
      })),
    trends: trendsOf(checks, step),
  } satisfies typeof CronSeriesSchema.Type;
});

export const listCronAuditChecks = Effect.fn('cronAudits.checks')(function* (
  access: AuditAccess | null,
  id: string,
  cursor: string | undefined,
) {
  yield* requireCronAudit(access, id);
  const before = cursor === undefined ? null : new Date(cursor);
  if (before && Number.isNaN(before.getTime()))
    return yield* new CronAuditRejected({ message: 'The cursor is not the nextCursor of a previous page.' });
  const repo = yield* CronAuditRepo;
  const found = yield* repo.listChecks(id, { limit: CHECKS_PER_PAGE + 1, before }).pipe(Effect.mapError(unavailable));
  const items = found.slice(0, CHECKS_PER_PAGE).map(toCheck);
  return {
    items,
    nextCursor: found.length > CHECKS_PER_PAGE ? (items.at(-1)?.dueAt ?? null) : null,
  } satisfies typeof CronChecksPageSchema.Type;
});
