import { Effect, Layer, Schema } from 'effect';
import { McpServer, Tool, Toolkit } from 'effect/ai';

import {
  CRON_SERIES_DAYS,
  CronAuditDetailSchema,
  CronAuditSchema,
  CronChecksPageSchema,
  CronSeriesSchema,
} from '@app-speed/audit/core/api-contract';
import {
  cronRunsPerMonth,
  CronMetricSchema,
  CronSettingsSchema,
  DEFAULT_CRON_SETTINGS,
} from '@app-speed/audit/core/domain';
import { AuditRepo, CronAuditRepo } from '@app-speed/audit/core/persistence';
import { currentMcpClient, isConfirmedBy, McpCaller, McpToolError, toolError } from '@app-speed/platform/mcp';
import { WorkspaceStore } from '@app-speed/workspace/api-runtime';

import { mcpAuditAccess, PortalLinks } from '../audit/mcp.js';
import { InstalledAuditFeatures } from '../runner/InstalledAuditFeatures.js';
import {
  createCronAudit,
  deleteCronAudit,
  getCronAudit,
  getCronAuditSeries,
  listCronAuditChecks,
  listCronAudits,
  pauseCronAudit,
  resumeCronAudit,
  updateCronAudit,
} from './cron-audits.js';

/** An hourly Cron Audit has over two thousand checks in 90 days, which is more than a model can use. */
const MAX_POINTS = 60;

const ProjectId = Schema.String.annotate({
  description: 'Project of the Cron Audit (from get_workspaces). Public View has no Cron Audits.',
});
const CronAuditId = Schema.String.annotate({ description: 'From list_cron_audits.' });
const target = { cronAuditId: CronAuditId, projectId: ProjectId };
const settings = {
  intervalHours: Schema.optional(CronSettingsSchema.fields.intervalHours),
  samples: Schema.optional(CronSettingsSchema.fields.samples),
  pauseAfterFailures: Schema.optional(CronSettingsSchema.fields.pauseAfterFailures),
};
const Changed = Schema.Struct({ cronAuditId: Schema.String, url: Schema.String });

const ListCronAudits = Tool.make('list_cron_audits', {
  description:
    'Lists the Cron Audits of a project: audits that repeat every N hours. Each has its state, its last check and ' +
    'the metrics that changed compared with earlier checks.',
  parameters: Schema.Struct({ projectId: ProjectId }),
  success: Schema.Struct({
    items: Schema.Array(Schema.Struct({ ...CronAuditSchema.fields, url: Schema.String })),
    url: Schema.String,
  }),
  failure: McpToolError,
  dependencies: [McpCaller],
})
  .annotate(Tool.Title, 'List Cron Audits')
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const GetCronAudit = Tool.make('get_cron_audit', {
  description:
    'Returns a Cron Audit with its measured steps and its checks, newest first. A check is one scheduled execution ' +
    'and consists of several audit runs: pass the auditId of a run to get_user_flow_audit_result for its details, ' +
    'for example to find out why a check failed.',
  parameters: Schema.Struct({
    ...target,
    checksCursor: Schema.optional(Schema.String.annotate({ description: 'checks.nextCursor of a previous call.' })),
  }),
  success: Schema.Struct({ ...CronAuditDetailSchema.fields, checks: CronChecksPageSchema, url: Schema.String }),
  failure: McpToolError,
  dependencies: [McpCaller],
})
  .annotate(Tool.Title, 'Get Cron Audit')
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const GetCronAuditSeries = Tool.make('get_cron_audit_series', {
  description:
    'Returns how the metrics of one step developed: per check the median, lowest and highest of its runs, and per ' +
    'metric the usual range and whether the last two checks are outside of it. A change is a hint and not a proof: ' +
    'compare the reports of representative runs from before and after to explain it.',
  parameters: Schema.Struct({
    ...target,
    step: Schema.optional(
      Schema.Finite.annotate({ description: 'stepIndex from get_cron_audit. The first step when omitted.' }),
    ),
    days: Schema.optional(Schema.Literals(CRON_SERIES_DAYS).annotate({ description: 'Defaults to 30.' })),
    metrics: Schema.optional(Schema.Array(CronMetricSchema).annotate({ description: 'All metrics when omitted.' })),
  }),
  success: Schema.Struct({
    ...CronSeriesSchema.fields,
    omittedPoints: Schema.Finite.annotate({
      description: `Older checks of the period that are left out. At most ${MAX_POINTS} points are returned.`,
    }),
    url: Schema.String,
  }),
  failure: McpToolError,
  dependencies: [McpCaller],
})
  .annotate(Tool.Title, 'Get Cron Audit values over time')
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const CreateCronAudit = Tool.make('create_cron_audit', {
  description: [
    'Repeats an audit every N hours and charts its metrics. Takes the auditId of a project audit that succeeded with',
    'a Lighthouse measurement, and keeps its journey. To repeat a new journey, schedule it as an audit first. The',
    'first check starts immediately. By default a check runs the audit 3 times every 6 hours and uses the medians,',
    'and the Cron Audit pauses itself after 3 failed checks in a row.',
  ].join(' '),
  parameters: Schema.Struct({ projectId: ProjectId, auditId: Schema.String, ...settings }),
  success: Schema.Struct({
    ...Changed.fields,
    ...CronSettingsSchema.fields,
    runsPerMonth: Schema.Finite,
  }),
  failure: McpToolError,
  dependencies: [McpCaller],
})
  .annotate(Tool.Title, 'Create Cron Audit')
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  // The runner opens the URLs of the journey.
  .annotate(Tool.OpenWorld, true);

const UpdateCronAudit = Tool.make('update_cron_audit', {
  description:
    'Changes the settings of a Cron Audit, or replaces its journey with the one of another successful audit ' +
    '(auditId), for example to repair a selector. Omitted settings stay as they are, and so do earlier values. ' +
    'Requires a workspace admin or its creator.',
  parameters: Schema.Struct({
    ...target,
    ...settings,
    auditId: Schema.optional(Schema.String.annotate({ description: 'Audit whose journey replaces the current one.' })),
  }),
  success: Changed,
  failure: McpToolError,
  dependencies: [McpCaller],
})
  .annotate(Tool.Title, 'Change Cron Audit')
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true);

const PauseCronAudit = Tool.make('pause_cron_audit', {
  description:
    'Stops a Cron Audit from starting checks until it is resumed. Requires a workspace admin or its creator.',
  parameters: Schema.Struct(target),
  success: Changed,
  failure: McpToolError,
  dependencies: [McpCaller],
})
  .annotate(Tool.Title, 'Pause Cron Audit')
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const ResumeCronAudit = Tool.make('resume_cron_audit', {
  description:
    'Resumes a paused Cron Audit. A check starts immediately and earlier failures no longer count. If it paused ' +
    'itself because of failures, find and fix the reason first. Requires a workspace admin or its creator.',
  parameters: Schema.Struct(target),
  success: Changed,
  failure: McpToolError,
  dependencies: [McpCaller],
})
  .annotate(Tool.Title, 'Resume Cron Audit')
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true);

const DeleteCronAudit = Tool.make('delete_cron_audit', {
  description:
    'Deletes a Cron Audit with its charts. Its audit runs stay. Pause it instead to keep the charts. Requires a ' +
    'workspace admin or its creator.',
  parameters: Schema.Struct({
    ...target,
    confirm: Schema.String.annotate({
      description: 'Must exactly match the title. Confirm with the user before calling; this cannot be undone.',
    }),
  }),
  success: Schema.Struct({ cronAuditId: Schema.String }),
  failure: McpToolError,
  dependencies: [McpCaller],
})
  .annotate(Tool.Title, 'Delete Cron Audit')
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const CronAuditMcpToolkit = Toolkit.make(
  ListCronAudits,
  GetCronAudit,
  GetCronAuditSeries,
  CreateCronAudit,
  UpdateCronAudit,
  PauseCronAudit,
  ResumeCronAudit,
  DeleteCronAudit,
);

/** Leaves out what was not passed, so that it does not overwrite a value. */
const definedSettings = ({ intervalHours, samples, pauseAfterFailures }: Partial<typeof CronSettingsSchema.Type>) => ({
  ...(intervalHours === undefined ? {} : { intervalHours }),
  ...(samples === undefined ? {} : { samples }),
  ...(pauseAfterFailures === undefined ? {} : { pauseAfterFailures }),
});

const CronAuditMcpToolsLive = CronAuditMcpToolkit.toLayer(
  Effect.gen(function* () {
    const services = yield* Effect.context<
      AuditRepo | CronAuditRepo | InstalledAuditFeatures | WorkspaceStore | PortalLinks
    >();
    const links = yield* PortalLinks;
    const changed = ({ cronAuditId, projectId }: { cronAuditId: string; projectId: string }) => ({
      cronAuditId,
      url: links.cron(cronAuditId, projectId),
    });
    return CronAuditMcpToolkit.of({
      list_cron_audits: Effect.fn('CronAuditMcpToolkit.list_cron_audits')(function* ({ projectId }) {
        const items = yield* listCronAudits(yield* mcpAuditAccess(projectId)).pipe(Effect.mapError(toolError));
        return {
          items: items.map((item) => ({ ...item, url: links.cron(item.cronAuditId, projectId) })),
          url: links.cron(null, projectId),
        };
      }, Effect.provide(services)),
      get_cron_audit: Effect.fn('CronAuditMcpToolkit.get_cron_audit')(function* (params) {
        const access = yield* mcpAuditAccess(params.projectId);
        const detail = yield* getCronAudit(access, params.cronAuditId).pipe(Effect.mapError(toolError));
        const checks = yield* listCronAuditChecks(access, params.cronAuditId, params.checksCursor).pipe(
          Effect.mapError(toolError),
        );
        return { ...detail, checks, url: changed(params).url };
      }, Effect.provide(services)),
      get_cron_audit_series: Effect.fn('CronAuditMcpToolkit.get_cron_audit_series')(function* (params) {
        const access = yield* mcpAuditAccess(params.projectId);
        const series = yield* getCronAuditSeries(access, params.cronAuditId, params).pipe(Effect.mapError(toolError));
        const wanted = new Set<string>(params.metrics ?? series.trends.map(({ metric }) => metric));
        return {
          ...series,
          points: series.points.slice(-MAX_POINTS).map((point) => ({
            ...point,
            values: Object.fromEntries(Object.entries(point.values).filter(([metric]) => wanted.has(metric))),
          })),
          trends: series.trends.filter(({ metric }) => wanted.has(metric)),
          omittedPoints: Math.max(0, series.points.length - MAX_POINTS),
          url: changed(params).url,
        };
      }, Effect.provide(services)),
      create_cron_audit: Effect.fn('CronAuditMcpToolkit.create_cron_audit')(function* (params) {
        const access = yield* mcpAuditAccess(params.projectId);
        const { account, clientId, clientName } = yield* currentMcpClient;
        const chosen = { ...DEFAULT_CRON_SETTINGS, ...definedSettings(params) };
        const { cronAuditId } = yield* createCronAudit(access, {
          auditId: params.auditId,
          settings: chosen,
          origin: { source: 'mcp', accountId: account.id, clientId, clientName },
        }).pipe(Effect.mapError(toolError));
        return {
          ...changed({ cronAuditId, projectId: params.projectId }),
          ...chosen,
          runsPerMonth: cronRunsPerMonth(chosen),
        };
      }, Effect.provide(services)),
      update_cron_audit: Effect.fn('CronAuditMcpToolkit.update_cron_audit')(function* (params) {
        const access = yield* mcpAuditAccess(params.projectId);
        const changes = definedSettings(params);
        yield* updateCronAudit(access, params.cronAuditId, {
          auditId: params.auditId,
          settings: Object.keys(changes).length > 0 ? changes : undefined,
        }).pipe(Effect.mapError(toolError));
        return changed(params);
      }, Effect.provide(services)),
      pause_cron_audit: Effect.fn('CronAuditMcpToolkit.pause_cron_audit')(function* (params) {
        yield* pauseCronAudit(yield* mcpAuditAccess(params.projectId), params.cronAuditId).pipe(
          Effect.mapError(toolError),
        );
        return changed(params);
      }, Effect.provide(services)),
      resume_cron_audit: Effect.fn('CronAuditMcpToolkit.resume_cron_audit')(function* (params) {
        yield* resumeCronAudit(yield* mcpAuditAccess(params.projectId), params.cronAuditId).pipe(
          Effect.mapError(toolError),
        );
        return changed(params);
      }, Effect.provide(services)),
      delete_cron_audit: Effect.fn('CronAuditMcpToolkit.delete_cron_audit')(function* (params) {
        const access = yield* mcpAuditAccess(params.projectId);
        const { title } = yield* getCronAudit(access, params.cronAuditId).pipe(Effect.mapError(toolError));
        if (!isConfirmedBy(title, params.confirm))
          return yield* new McpToolError({
            message:
              'confirm does not match the title. Check the Cron Audit with get_cron_audit and confirm with the user.',
          });
        yield* deleteCronAudit(access, params.cronAuditId).pipe(Effect.mapError(toolError));
        return { cronAuditId: params.cronAuditId };
      }, Effect.provide(services)),
    });
  }),
);

/** Lets agents do everything that the Cron Audit pages of the portal offer. */
export const CronAuditMcpLive = McpServer.toolkit(CronAuditMcpToolkit).pipe(
  Layer.provide(CronAuditMcpToolsLive),
  Layer.provide(PortalLinks.layer),
);
