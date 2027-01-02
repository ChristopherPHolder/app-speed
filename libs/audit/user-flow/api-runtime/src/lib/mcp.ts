import { Effect, Layer, Option, Predicate, Schema } from 'effect';
import { McpServer, Tool, Toolkit } from 'effect/ai';
import {
  canManageShareLink,
  mcpAuditAccess,
  mcpAuditProject,
  PortalLinks,
  RunnerLifecycle,
} from '@app-speed/audit/core/api-runtime';
import { AuditRepo, AuditRunIdSchema, type AuditRunRecord } from '@app-speed/audit/core/persistence';
import {
  getPartialResults,
  StoredUserFlowAuditDefinitionSchema,
  summarizeResults,
  UserFlowFailureSchema,
  UserFlowAuditDefinitionSchema,
  UserFlowResultSummarySchema,
  USER_FLOW_AUDIT_KIND_LITERAL,
} from '@app-speed/audit/user-flow/domain';
import { UserFlowAuditRepo, UserFlowAuditScheduler } from '@app-speed/audit/user-flow/persistence';
import { currentMcpClient, isConfirmedBy, McpCaller, McpToolError } from '@app-speed/platform/mcp';
import { WorkspaceStore } from '@app-speed/workspace/api-runtime';

const ProjectIdParameter = Schema.optional(
  Schema.String.annotate({
    description:
      'Project to act in (from get_workspaces). Omit to use Public View, where audits are visible to everyone.',
  }),
);
const RunStatus = Schema.Literals(['SCHEDULED', 'IN_PROGRESS', 'COMPLETE']);

export const ScheduleUserFlowAudit = Tool.make('schedule_user_flow_audit', {
  description: [
    'Schedules a user-flow audit, which measures a journey with Lighthouse or records Chrome traces of it, and returns',
    'immediately with its auditId and queue position.',
    'Audits take one to several minutes: poll get_audit_status until status is COMPLETE, then call',
    'get_user_flow_audit_result.',
    'Steps run in order in a real browser. Wrap what to measure in measurement steps:',
    '{type:"customStep",step:"startNavigation"} + {type:"navigate",url} + {type:"customStep",step:"endNavigation"}',
    'measures a page load; startTimespan/endTimespan measure interactions (click, change, keyDown, scroll, …) in',
    'between; {type:"customStep",step:"snapshot"} audits the current page state; {type:"customStep",',
    'step:"startTrace",name} + {type:"customStep",step:"stopTrace"} record a Chrome performance trace of everything',
    'in between, for a person to inspect. At least one measurement is required. An audit cannot have both Lighthouse',
    'steps and traces: schedule two audits for that. Traces cannot overlap. Optional throttling {latencyMs,',
    'downloadKbps, uploadKbps, cpuSlowdown} applies to every measurement; 0 means no limit and cpuSlowdown 1 no slowdown. Steps follow the Chrome DevTools',
    'Recorder (Puppeteer Replay) format.',
  ].join(' '),
  parameters: Schema.Struct({ projectId: ProjectIdParameter, audit: UserFlowAuditDefinitionSchema }),
  success: Schema.Struct({
    auditId: Schema.String,
    queuePosition: Schema.Finite,
    projectId: Schema.NullOr(Schema.String),
    url: Schema.String,
  }),
  failure: McpToolError,
  dependencies: [McpCaller],
})
  .annotate(Tool.Title, 'Schedule user-flow audit')
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  // The runner opens the URLs in the audit definition.
  .annotate(Tool.OpenWorld, true);

export const GetUserFlowAudit = Tool.make('get_user_flow_audit', {
  description:
    'Returns a user-flow audit definition (title, device, steps), its status and who can open it. Useful to re-run or ' +
    'edit an audit, or to get the link of one that is already shared.',
  parameters: Schema.Struct({ auditId: Schema.String, projectId: ProjectIdParameter }),
  success: Schema.Struct({
    auditId: Schema.String,
    status: RunStatus,
    queuePosition: Schema.Finite,
    audit: StoredUserFlowAuditDefinitionSchema,
    url: Schema.String,
    shareUrl: Schema.NullOr(Schema.String).annotate({
      description: 'Opens the results without an account. null while the audit is private to its project.',
    }),
    canShare: Schema.Boolean.annotate({
      description: 'Whether this account may create and end the share link. Always false in Public View.',
    }),
  }),
  failure: McpToolError,
  dependencies: [McpCaller],
})
  .annotate(Tool.Title, 'Get user-flow audit')
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const GetUserFlowAuditResult = Tool.make('get_user_flow_audit_result', {
  description:
    'Summarizes a completed user-flow audit per step: Lighthouse category scores (0-100), core metrics and the ' +
    'top recommendations (Lighthouse insights with estimated savings). Lists recorded traces, which are inspected on the ' +
    'linked page. Returns the error for failed runs.',
  parameters: Schema.Struct({ auditId: Schema.String, projectId: ProjectIdParameter }),
  success: Schema.Union([
    Schema.Struct({
      status: Schema.Literal('SUCCESS'),
      ...UserFlowResultSummarySchema.fields,
      url: Schema.String,
    }),
    Schema.Struct({
      status: Schema.Literal('FAILURE'),
      error: UserFlowFailureSchema,
      partialResult: Schema.optional(UserFlowResultSummarySchema),
      url: Schema.String,
    }),
  ]),
  failure: McpToolError,
  dependencies: [McpCaller],
})
  .annotate(Tool.Title, 'Get user-flow audit result')
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const ShareUserFlowAudit = Tool.make('share_user_flow_audit', {
  description: [
    'Makes the results of a project audit public to anyone who has the returned shareUrl, without an account, until',
    'sharing stops. Only call this when the user asks to share the audit or make it public. The link shows the title,',
    'device, progress, scores, report, screenshots and traces of this one audit, but not its steps. Requires a',
    'workspace admin or the creator of the audit. Sharing again returns the same link. Audits in Public View are',
    'already open to everyone, so their normal URL is returned.',
  ].join(' '),
  parameters: Schema.Struct({ auditId: Schema.String, projectId: ProjectIdParameter }),
  success: Schema.Struct({ auditId: Schema.String, shareUrl: Schema.String }),
  failure: McpToolError,
  dependencies: [McpCaller],
})
  .annotate(Tool.Title, 'Share user-flow audit')
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  // Publishes results beyond the workspace, so clients should ask the user.
  .annotate(Tool.OpenWorld, true);

export const StopSharingUserFlowAudit = Tool.make('stop_sharing_user_flow_audit', {
  description:
    'Ends the share link of a project audit, so that only project members can open it. The link never works again: ' +
    'sharing later creates another one. Requires a workspace admin or the creator of the audit.',
  parameters: Schema.Struct({
    auditId: Schema.String,
    projectId: ProjectIdParameter,
    confirm: Schema.String.annotate({
      description: 'Must exactly match the audit title. Confirm with the user before calling; this cannot be undone.',
    }),
  }),
  success: Schema.Struct({ auditId: Schema.String, shareUrl: Schema.Null }),
  failure: McpToolError,
  dependencies: [McpCaller],
})
  .annotate(Tool.Title, 'Stop sharing user-flow audit')
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const UserFlowMcpToolkit = Toolkit.make(
  ScheduleUserFlowAudit,
  GetUserFlowAudit,
  GetUserFlowAuditResult,
  ShareUserFlowAudit,
  StopSharingUserFlowAudit,
);

const StoredError = Schema.Struct({ name: Schema.optional(Schema.String), message: Schema.optional(Schema.String) });
const describeError = (error: unknown) => {
  const decoded = Schema.decodeUnknownOption(StoredError)(error);
  return {
    name: Option.flatMapNullishOr(decoded, (value) => value.name).pipe(Option.getOrElse(() => 'Error')),
    message: Option.flatMapNullishOr(decoded, (value) => value.message).pipe(
      Option.orElse(() => Option.liftPredicate(error, Predicate.isString)),
      Option.getOrElse(() => 'The audit failed.'),
    ),
  };
};

const unavailable = () => new McpToolError({ message: 'The audit could not be loaded. Please try again.' });

export const UserFlowMcpToolsLive = UserFlowMcpToolkit.toLayer(
  Effect.gen(function* () {
    const services = yield* Effect.context<
      AuditRepo | UserFlowAuditRepo | UserFlowAuditScheduler | RunnerLifecycle | WorkspaceStore | PortalLinks
    >();
    const repo = yield* AuditRepo;
    const userFlowRepo = yield* UserFlowAuditRepo;
    const scheduler = yield* UserFlowAuditScheduler;
    const runnerLifecycle = yield* RunnerLifecycle;
    const links = yield* PortalLinks;

    const requireRun = Effect.fn('requireRun')(function* (auditId: string, projectId: string | null) {
      const notFound = new McpToolError({
        message: `User-flow audit ${auditId} was not found in this scope. Audits in a project require its projectId.`,
      });
      const id = yield* Schema.decodeEffect(AuditRunIdSchema)(auditId).pipe(Effect.mapError(() => notFound));
      const run = yield* repo.getRunById(id).pipe(Effect.mapError(unavailable));
      if (run === null || run.kind !== USER_FLOW_AUDIT_KIND_LITERAL || run.projectId !== projectId)
        return yield* notFound;
      return run;
    });

    const requireDefinition = Effect.fn('requireDefinition')(function* (run: AuditRunRecord) {
      const audit = yield* userFlowRepo.getDefinition(run.templateId).pipe(Effect.mapError(unavailable));
      return audit ?? (yield* unavailable());
    });

    const notAllowedToShare = () =>
      new McpToolError({
        message:
          'Only workspace admins and the creator of this audit can change who can open it. Ask one of them, or use ' +
          'get_user_flow_audit to see whether it is already shared.',
      });

    return UserFlowMcpToolkit.of({
      schedule_user_flow_audit: Effect.fn('UserFlowMcpToolkit.schedule_user_flow_audit')(function* (params) {
        const projectId = yield* mcpAuditProject(params.projectId);
        const client = yield* currentMcpClient;
        const { account } = yield* McpCaller;
        const auditId = yield* scheduler
          .schedule(params.audit, projectId, {
            source: 'mcp',
            accountId: account.id,
            clientId: client.clientId,
            clientName: client.clientName,
          })
          .pipe(Effect.mapError(() => new McpToolError({ message: 'The audit could not be scheduled.' })));
        const queuePosition = yield* repo.getQueuePosition(auditId).pipe(Effect.mapError(unavailable));
        yield* runnerLifecycle.requestActivation;
        return {
          auditId,
          queuePosition: queuePosition ?? 0,
          projectId,
          url: links.audit(USER_FLOW_AUDIT_KIND_LITERAL, auditId, projectId),
        };
      }, Effect.provide(services)),
      get_user_flow_audit: Effect.fn('UserFlowMcpToolkit.get_user_flow_audit')(function* (params) {
        const access = yield* mcpAuditAccess(params.projectId);
        const projectId = access?.projectId ?? null;
        const run = yield* requireRun(params.auditId, projectId);
        const audit = yield* requireDefinition(run);
        const url = links.audit(USER_FLOW_AUDIT_KIND_LITERAL, run.id, projectId);
        const sharedUrl = run.shareToken && links.shared(USER_FLOW_AUDIT_KIND_LITERAL, run.id, run.shareToken);
        return {
          auditId: run.id,
          status: run.status,
          queuePosition: (yield* repo.getQueuePosition(run.id).pipe(Effect.mapError(unavailable))) ?? 0,
          audit,
          url,
          shareUrl: access === null ? url : sharedUrl,
          canShare: canManageShareLink(run, access),
        };
      }, Effect.provide(services)),
      get_user_flow_audit_result: Effect.fn('UserFlowMcpToolkit.get_user_flow_audit_result')(function* (params) {
        const projectId = yield* mcpAuditProject(params.projectId);
        const run = yield* requireRun(params.auditId, projectId);
        const url = links.audit(USER_FLOW_AUDIT_KIND_LITERAL, run.id, projectId);
        const result = yield* userFlowRepo.getResultByRunId(run.id).pipe(Effect.mapError(unavailable));
        if (result === null)
          return yield* new McpToolError({
            message: `Audit ${run.id} is ${run.status.toLowerCase().replace('_', ' ')}; poll get_audit_status until COMPLETE.`,
          });
        if (result.status === 'FAILURE') {
          const error = {
            ...describeError(result.error),
            ...Schema.decodeUnknownSync(UserFlowFailureSchema)({
              ...(result.error && typeof result.error === 'object' ? result.error : {}),
              ...describeError(result.error),
            }),
          };
          const partialResults = getPartialResults(error);
          const partialResult =
            partialResults.length > 0
              ? yield* summarizeResults(partialResults).pipe(Effect.orElseSucceed(() => undefined))
              : undefined;
          return {
            status: 'FAILURE' as const,
            error: { ...error, partialResult: undefined, partialResults: undefined },
            partialResult,
            url,
          };
        }
        const summary = yield* summarizeResults(result.results).pipe(
          Effect.mapError(
            () => new McpToolError({ message: `The result could not be summarized. Open the full report: ${url}` }),
          ),
        );
        return { status: 'SUCCESS' as const, ...summary, url };
      }, Effect.provide(services)),
      share_user_flow_audit: Effect.fn('UserFlowMcpToolkit.share_user_flow_audit')(function* (params) {
        const access = yield* mcpAuditAccess(params.projectId);
        const run = yield* requireRun(params.auditId, access?.projectId ?? null);
        if (access === null)
          return { auditId: run.id, shareUrl: links.audit(USER_FLOW_AUDIT_KIND_LITERAL, run.id, null) };
        if (!canManageShareLink(run, access)) return yield* notAllowedToShare();
        const failed = () => new McpToolError({ message: 'The audit could not be shared. Please try again.' });
        const shareToken = yield* repo.share(run.id).pipe(Effect.mapError(failed));
        if (shareToken === null) return yield* failed();
        return { auditId: run.id, shareUrl: links.shared(USER_FLOW_AUDIT_KIND_LITERAL, run.id, shareToken) };
      }, Effect.provide(services)),
      stop_sharing_user_flow_audit: Effect.fn('UserFlowMcpToolkit.stop_sharing_user_flow_audit')(function* (params) {
        const access = yield* mcpAuditAccess(params.projectId);
        const run = yield* requireRun(params.auditId, access?.projectId ?? null);
        if (access === null)
          return yield* new McpToolError({
            message: 'Audits in Public View are open to everyone. They have no share link that could be ended.',
          });
        if (!canManageShareLink(run, access)) return yield* notAllowedToShare();
        const { title } = yield* requireDefinition(run);
        if (!isConfirmedBy(title, params.confirm))
          return yield* new McpToolError({
            message:
              'confirm does not match the audit title. Check the audit with get_user_flow_audit and confirm with the user.',
          });
        yield* repo
          .unshare(run.id)
          .pipe(Effect.mapError(() => new McpToolError({ message: 'The audit is still shared. Please try again.' })));
        return { auditId: run.id, shareUrl: null };
      }, Effect.provide(services)),
    });
  }),
);

/** User-flow audit tools. Requires the audit repositories, scheduler, runner lifecycle and `WorkspaceStore`. */
export const UserFlowMcpLive = McpServer.toolkit(UserFlowMcpToolkit).pipe(
  Layer.provide(UserFlowMcpToolsLive),
  Layer.provide(PortalLinks.layer),
);
