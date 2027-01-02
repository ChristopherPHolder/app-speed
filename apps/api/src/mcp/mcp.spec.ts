import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { ConfigProvider, Effect, Layer, ManagedRuntime, Schema } from 'effect';
import { HttpRouter } from 'effect/http';
import { NodeHttpServer } from '@effect/platform-node';
import { Identity, SignInRequired } from '@app-speed/platform/identity';
import { WorkspaceActionSchema } from '@app-speed/workspace/domain';
import { WorkspaceStore, makeWorkspaceSql, runWorkspaceTransaction } from '@app-speed/workspace/api-runtime';
import { RunnerLifecycle } from '@app-speed/audit/core/api-runtime';
import {
  AuditRunIdSchema,
  AuditRepo,
  SqliteDbClient,
  SqliteAuditRepoLive,
  SqliteAuditHistoryRepoLive,
  SqliteRecordPersistenceLive,
  SqliteCronAuditRepoLive,
} from '@app-speed/audit/core/persistence';
import {
  SqliteUserFlowAuditRepoLive,
  SqliteUserFlowAuditSchedulerLive,
  UserFlowAuditRepo,
  UserFlowAuditScheduler,
} from '@app-speed/audit/user-flow/persistence';

import { InstalledAuditFeaturesLive } from '../http/InstalledAuditFeatures';
import { Api } from '../http/Api';
import { mcpRequest, readMcpResponse } from '../testing/mcp';
import { McpLive } from './Mcp';

const workspaceA = '00000000-0000-4000-8000-000000000001';
const projectA = '00000000-0000-4000-8000-000000000003';
const projectB = '00000000-0000-4000-8000-000000000004';
const resource = 'https://appspeed.dev/mcp';
const definition = {
  title: 'Checkout',
  device: 'mobile',
  steps: [
    { type: 'customStep', step: 'startNavigation' },
    { type: 'navigate', url: 'https://example.com' },
    { type: 'customStep', step: 'endNavigation' },
  ],
};
const clients: Record<string, string> = {
  admin: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
  member: 'https://chatgpt.com/oauth/client.json',
  ungranted: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
};

/** The tool that does what an endpoint does. Each action of a workspace counts as an endpoint. */
const agentTools: Record<string, string> = {
  'workspaces.overview': 'get_workspaces',
  'workspaces.action.createWorkspace': 'create_workspace',
  'workspaces.action.renameWorkspace': 'rename_workspace',
  'workspaces.action.setWorkspaceLogo': 'set_workspace_logo',
  'workspaces.action.deleteWorkspace': 'delete_workspace',
  'workspaces.action.inviteMember': 'invite_member',
  'workspaces.action.revokeInvitation': 'revoke_invitation',
  'workspaces.action.acceptInvitation': 'accept_invitation',
  'workspaces.action.declineInvitation': 'decline_invitation',
  'workspaces.action.setRole': 'set_member_role',
  'workspaces.action.removeMember': 'remove_member',
  'workspaces.action.leaveWorkspace': 'leave_workspace',
  'workspaces.action.createProject': 'create_project',
  'workspaces.action.renameProject': 'rename_project',
  'workspaces.action.deleteProject': 'delete_project',
  'workspaces.action.grantProjectAccess': 'grant_project_access',
  'workspaces.action.revokeProjectAccess': 'revoke_project_access',
  'audit.history': 'list_audits',
  'cronAudit.listCronAudits': 'list_cron_audits',
  'cronAudit.createCronAudit': 'create_cron_audit',
  'cronAudit.getCronAudit': 'get_cron_audit',
  'cronAudit.updateCronAudit': 'update_cron_audit',
  'cronAudit.deleteCronAudit': 'delete_cron_audit',
  'cronAudit.pauseCronAudit': 'pause_cron_audit',
  'cronAudit.resumeCronAudit': 'resume_cron_audit',
  'cronAudit.getCronAuditSeries': 'get_cron_audit_series',
  'cronAudit.listCronAuditChecks': 'get_cron_audit',
  'userFlowAudit.history': 'list_audits',
  'userFlowAudit.scheduleUserFlowAudit': 'schedule_user_flow_audit',
  'userFlowAudit.findUserFlowAuditById': 'get_user_flow_audit',
  'userFlowAudit.summaryById': 'get_audit_status',
  'userFlowAudit.watchById': 'get_audit_status',
  'userFlowAudit.resultById': 'get_user_flow_audit_result',
  'userFlowAudit.shareById': 'share_user_flow_audit',
  'userFlowAudit.unshareById': 'stop_sharing_user_flow_audit',
};
/** Endpoints that are not for agents, with the reason. */
const withoutTool: Record<string, string> = {
  'userFlowAudit.reportById': 'A page for people. get_user_flow_audit_result returns its values and its link.',
  'userFlowAudit.traceByFile': 'A file of many megabytes for people. get_user_flow_audit_result lists and links it.',
  'health.get': 'Checked by the load balancer.',
  'runner.claim': 'Used by the runner with its own credential.',
  'runner.complete': 'Used by the runner with its own credential.',
  'runner.storeFile': 'Used by the runner with its own credential.',
  'runner.heartbeat': 'Used by the runner with its own credential.',
  'runner.shutdown': 'Used by the runner with its own credential.',
};

const base = Layer.provideMerge(
  Layer.mergeAll(SqliteRecordPersistenceLive, SqliteCronAuditRepoLive),
  SqliteDbClient.live,
);
const repos = Layer.provideMerge(SqliteAuditHistoryRepoLive, Layer.provideMerge(SqliteAuditRepoLive, base));
const persistence = Layer.provideMerge(
  InstalledAuditFeaturesLive,
  Layer.provideMerge(SqliteUserFlowAuditRepoLive, Layer.provideMerge(SqliteUserFlowAuditSchedulerLive, repos)),
);

type ToolResult = {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content: ReadonlyArray<{ type: string; text: string }>;
};
const Tools = Schema.Struct({
  tools: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      annotations: Schema.Struct({
        title: Schema.optional(Schema.String),
        readOnlyHint: Schema.Boolean,
        destructiveHint: Schema.Boolean,
        openWorldHint: Schema.Boolean,
      }),
    }),
  ),
});

describe('App Speed MCP server', () => {
  let db: PGlite;
  let directory: string;
  let runtime: ManagedRuntime.ManagedRuntime<Layer.Success<typeof persistence>, Layer.Error<typeof persistence>>;
  let app: { handler: (request: Request) => Promise<Response>; dispose: () => Promise<void> };
  let id = 0;

  const post = async (account: string | undefined, body: unknown, headers: Record<string, string> = {}) => {
    const response = await app.handler(
      new Request(resource, {
        method: 'POST',
        headers: {
          Accept: 'application/json, text/event-stream',
          'Content-Type': 'application/json',
          ...(account ? { Authorization: `Bearer ${account}` } : {}),
          ...headers,
        },
        body: JSON.stringify(body),
      }),
    );
    return response;
  };
  const read = async (response: Response) => {
    const text = await response.text();
    if (!response.headers.get('content-type')?.includes('event-stream')) return JSON.parse(text);
    return text
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice(6)))
      .at(-1);
  };
  const sessions = new Map<string, Record<string, string>>();
  const session = async (account: string) => {
    const existing = sessions.get(account);
    if (existing) return existing;
    const init = await post(account, {
      jsonrpc: '2.0',
      id: ++id,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: account === 'admin' ? 'claude-ai' : 'openai-mcp', version: '1.0.0' },
      },
    });
    expect(init.status).toBe(200);
    await read(init);
    const headers = {
      'Mcp-Session-Id': init.headers.get('mcp-session-id') ?? '',
      'MCP-Protocol-Version': '2025-11-25',
    };
    expect((await post(account, { jsonrpc: '2.0', method: 'notifications/initialized' }, headers)).status).toBe(202);
    sessions.set(account, headers);
    return headers;
  };
  const rpc = async (account: string, method: string, params: unknown) => {
    const message = await read(
      await post(account, { jsonrpc: '2.0', id: ++id, method, params }, await session(account)),
    );
    if (message.error) throw new Error(`${method} failed: ${JSON.stringify(message.error)}`);
    return message.result;
  };
  const call = (account: string, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> =>
    rpc(account, 'tools/call', { name, arguments: args });
  const ok = async (account: string, name: string, args: Record<string, unknown> = {}) => {
    const result = await call(account, name, args);
    expect(result.isError, result.content[0]?.text).toBe(false);
    return result.structuredContent ?? {};
  };
  const failure = async (account: string, name: string, args: Record<string, unknown> = {}) => {
    const result = await call(account, name, args);
    expect(result.isError).toBe(true);
    return result.content[0]?.text ?? '';
  };

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'mcp-api-'));
    db = new PGlite();
    for (const migration of ['0004_workspaces_and_projects', '0005_workspace_logo'])
      await db.exec(await readFile(new URL(`../../migrations/${migration}.sql`, import.meta.url), 'utf8'));
    await db.query(`INSERT INTO accounts(id,email,name,image_url) VALUES
      ('admin','admin@example.com','Admin',''), ('member','member@example.com','Member',''),
      ('ungranted','ungranted@example.com','Ungranted','')`);
    await db.query("INSERT INTO workspaces(id,name) VALUES ($1,'PushBased')", [workspaceA]);
    await db.query(
      `INSERT INTO workspace_members(workspace_id,account_id,role) VALUES
      ($1,'admin','admin'),($1,'member','member'),($1,'ungranted','member')`,
      [workspaceA],
    );
    await db.query("INSERT INTO projects(id,workspace_id,name) VALUES ($1,$3,'Storefront'),($2,$3,'Docs')", [
      projectA,
      projectB,
      workspaceA,
    ]);
    await db.query("INSERT INTO project_members(workspace_id,project_id,account_id) VALUES ($1,$2,'member')", [
      workspaceA,
      projectA,
    ]);
    const config = Layer.succeed(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown({
        SQLITE_PATH: join(directory, 'audits.sqlite'),
        MCP_RESOURCE_URL: resource,
        CLERK_PUBLISHABLE_KEY: `pk_live_${Buffer.from('clerk.appspeed.dev$').toString('base64').replace(/=+$/, '')}`,
        PORTAL_URL: 'https://appspeed.dev',
        CLERK_AUTHORIZED_PARTIES: 'https://appspeed.dev',
      }),
    );
    runtime = ManagedRuntime.make(persistence.pipe(Layer.provide(config)));
    app = HttpRouter.toWebHandler(
      McpLive.pipe(
        Layer.provide(Layer.succeedContext(await runtime.context())),
        Layer.provide(
          Layer.succeed(WorkspaceStore, { transaction: (use) => runWorkspaceTransaction(makeWorkspaceSql(db), use) }),
        ),
        Layer.provide(
          Layer.succeed(Identity, {
            authenticate: (authorization) =>
              authorization === 'Bearer portal-session'
                ? Effect.succeed({ id: 'member', email: 'member@example.com', name: 'member', imageUrl: '' })
                : Effect.fail(new SignInRequired({ message: 'Your session has expired.' })),
            authenticateAgent: (authorization, audience) => {
              const account = authorization?.replace('Bearer ', '') ?? '';
              return audience === resource && clients[account]
                ? Effect.succeed({
                    account: { id: account, email: `${account}@example.com`, name: account, imageUrl: '' },
                    clientId: clients[account],
                    scopes: ['profile', 'email'],
                  })
                : Effect.fail(new SignInRequired({ message: 'Reconnect App Speed.' }));
            },
          }),
        ),
        Layer.provide(
          Layer.succeed(RunnerLifecycle, {
            requestActivation: Effect.void,
            requestInactivationIfQueueEmpty: () => Effect.succeed({ shouldTerminate: false }),
          }),
        ),
        Layer.provide(config),
        Layer.provide(NodeHttpServer.layerHttpServices),
      ),
      { disableLogger: true },
    );
  }, 30000);
  afterAll(async () => {
    await app?.dispose();
    await runtime?.dispose();
    await db?.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('requires an OAuth token for the MCP resource', async () => {
    const response = await post(undefined, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain(
      'resource_metadata="https://appspeed.dev/.well-known/oauth-protected-resource/mcp"',
    );
  });

  it('annotates every tool for client confirmation and directory review', async () => {
    const { tools } = Schema.decodeUnknownSync(Tools)(await rpc('member', 'tools/list', {}));
    const byName = new Map(tools.map((tool) => [tool.name, tool.annotations]));
    expect([...byName.keys()].sort()).toEqual(
      [
        'accept_invitation',
        'create_cron_audit',
        'create_project',
        'create_workspace',
        'decline_invitation',
        'delete_cron_audit',
        'delete_project',
        'delete_workspace',
        'get_audit_status',
        'get_cron_audit',
        'get_cron_audit_series',
        'get_user_flow_audit',
        'get_user_flow_audit_result',
        'get_workspaces',
        'grant_project_access',
        'invite_member',
        'leave_workspace',
        'list_audits',
        'list_cron_audits',
        'pause_cron_audit',
        'remove_member',
        'rename_project',
        'rename_workspace',
        'resume_cron_audit',
        'revoke_invitation',
        'revoke_project_access',
        'schedule_user_flow_audit',
        'set_member_role',
        'set_workspace_logo',
        'share_user_flow_audit',
        'stop_sharing_user_flow_audit',
        'update_cron_audit',
      ].sort(),
    );
    for (const annotations of byName.values()) expect(annotations.title).toBeTruthy();
    for (const name of ['get_workspaces', 'list_audits', 'get_audit_status', 'get_user_flow_audit_result'])
      expect(byName.get(name)).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
    for (const name of [
      'delete_workspace',
      'delete_project',
      'remove_member',
      'leave_workspace',
      'stop_sharing_user_flow_audit',
      'delete_cron_audit',
    ])
      expect(byName.get(name)).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    for (const name of ['schedule_user_flow_audit', 'share_user_flow_audit', 'create_cron_audit'])
      expect(byName.get(name)).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: true });
  });

  it('offers agents everything that the API offers people', async () => {
    const { tools } = Schema.decodeUnknownSync(Tools)(await rpc('member', 'tools/list', {}));
    const endpoints = Object.values(Api.groups).flatMap((group) =>
      Object.keys(group.endpoints).map((endpoint) => `${group.identifier}.${endpoint}`),
    );
    const actions = WorkspaceActionSchema.members.map(({ fields }) => `workspaces.action.${fields.action.literal}`);
    const required = [...endpoints.filter((endpoint) => endpoint !== 'workspaces.action'), ...actions];
    // A new endpoint needs a tool in the same change. See docs/adr/ADR-0013-agent-parity.md.
    expect(required.sort()).toEqual([...Object.keys(agentTools), ...Object.keys(withoutTool)].sort());
    expect(Object.values(agentTools).filter((tool) => !tools.some(({ name }) => name === tool))).toEqual([]);
    const reachable = new Set(Object.values(agentTools));
    expect(tools.map(({ name }) => name).filter((name) => !reachable.has(name))).toEqual([]);
  });

  it('lists only the workspaces of the connected account', async () => {
    const overview = await ok('member', 'get_workspaces');
    expect(overview).toMatchObject({
      account: { id: 'member' },
      workspaces: [{ id: workspaceA, name: 'PushBased', role: 'member' }],
    });
  });

  it('schedules attributed project audits and enforces project access on every call', async () => {
    const scheduled = await ok('member', 'schedule_user_flow_audit', { projectId: projectA, audit: definition });
    expect(scheduled).toMatchObject({
      projectId: projectA,
      queuePosition: expect.any(Number),
      url: `https://appspeed.dev/audits/user-flow/${scheduled['auditId']}?projectId=${projectA}`,
    });
    const auditId = String(scheduled['auditId']);

    const page = await ok('member', 'list_audits', { projectId: projectA });
    expect(page['items']).toEqual([
      expect.objectContaining({ auditId, source: 'mcp', clientName: 'ChatGPT', status: 'SCHEDULED' }),
    ]);
    const measuring = async (measurementType: string) =>
      (await ok('member', 'list_audits', { projectId: projectA, measurementType }))['items'];
    expect(await measuring('lighthouse')).toHaveLength(1);
    expect(await measuring('trace')).toEqual([]);
    expect(await ok('admin', 'get_audit_status', { auditId, projectId: projectA })).toMatchObject({
      auditId,
      status: 'SCHEDULED',
      source: 'mcp',
      clientName: 'ChatGPT',
    });

    const stored = await runtime.runPromise(
      Effect.gen(function* () {
        const repo = yield* AuditRepo;
        return yield* repo.getRunById(Schema.decodeUnknownSync(AuditRunIdSchema)(auditId));
      }),
    );
    expect(stored?.createdBy).toBe('member');

    expect(await failure('ungranted', 'schedule_user_flow_audit', { projectId: projectA, audit: definition })).toMatch(
      /does not exist or you do not have access/,
    );
    expect(await failure('ungranted', 'list_audits', { projectId: projectA })).toMatch(/do not have access/);
    // An audit ID alone never reaches a project audit from Public View or another project.
    expect(await failure('member', 'get_audit_status', { auditId })).toMatch(/not found in this scope/);
    expect(await failure('admin', 'get_user_flow_audit', { auditId, projectId: projectB })).toMatch(/not found/);
    expect((await ok('member', 'list_audits'))['items']).toEqual([]);
  });

  it('lets the creator and admins share a project audit and stop sharing it', async () => {
    const schedule = async (account: string) =>
      String((await ok(account, 'schedule_user_flow_audit', { projectId: projectA, audit: definition }))['auditId']);
    const storedToken = (auditId: string) =>
      runtime.runPromise(
        Effect.gen(function* () {
          const repo = yield* AuditRepo;
          return (yield* repo.getRunById(Schema.decodeUnknownSync(AuditRunIdSchema)(auditId)))?.shareToken;
        }),
      );
    const target = { auditId: await schedule('member'), projectId: projectA };
    expect(await ok('member', 'get_user_flow_audit', target)).toMatchObject({ shareUrl: null, canShare: true });

    const shared = await ok('member', 'share_user_flow_audit', target);
    const token = await storedToken(target.auditId);
    expect(token).toBeTruthy();
    expect(shared).toEqual({
      auditId: target.auditId,
      shareUrl: `https://appspeed.dev/shared/user-flow/${target.auditId}?share=${token}`,
    });
    // An admin who did not create the audit gets the same link.
    expect(await ok('admin', 'share_user_flow_audit', target)).toEqual(shared);
    expect(await ok('admin', 'get_user_flow_audit', target)).toMatchObject({
      shareUrl: shared['shareUrl'],
      canShare: true,
    });

    expect(await failure('member', 'stop_sharing_user_flow_audit', { ...target, confirm: 'Other' })).toMatch(
      /^confirm does not match the audit title\.(?!.*Checkout)/,
    );
    expect(await storedToken(target.auditId)).toBe(token);
    const stop = { ...target, confirm: ' checkout ' };
    expect(await ok('member', 'stop_sharing_user_flow_audit', stop)).toEqual({
      auditId: target.auditId,
      shareUrl: null,
    });
    expect(await storedToken(target.auditId)).toBeNull();
    expect((await ok('member', 'share_user_flow_audit', target))['shareUrl']).not.toBe(shared['shareUrl']);

    // Other members can pass on a link that exists, but not create or end one.
    const byAdmin = { auditId: await schedule('admin'), projectId: projectA };
    expect(await failure('member', 'share_user_flow_audit', byAdmin)).toMatch(/Only workspace admins and the creator/);
    expect(await storedToken(byAdmin.auditId)).toBeNull();
    const { shareUrl } = await ok('admin', 'share_user_flow_audit', byAdmin);
    expect(await ok('member', 'get_user_flow_audit', byAdmin)).toMatchObject({ shareUrl, canShare: false });
    expect(await failure('member', 'stop_sharing_user_flow_audit', { ...byAdmin, confirm: 'Checkout' })).toMatch(
      /Only workspace admins and the creator/,
    );
    expect(await storedToken(byAdmin.auditId)).toBeTruthy();

    for (const name of ['share_user_flow_audit', 'stop_sharing_user_flow_audit']) {
      expect(await failure('ungranted', name, stop)).toMatch(/do not have access/);
      expect(await failure('member', name, { auditId: target.auditId, confirm: 'Checkout' })).toMatch(
        /not found in this scope/,
      );
      expect(await failure('admin', name, { ...stop, projectId: projectB })).toMatch(/not found in this scope/);
    }
  });

  it('shares a public audit by its normal URL', async () => {
    const { auditId, url } = await ok('member', 'schedule_user_flow_audit', { audit: definition });
    expect(await ok('admin', 'share_user_flow_audit', { auditId })).toEqual({ auditId, shareUrl: url });
    expect(await ok('admin', 'get_user_flow_audit', { auditId })).toMatchObject({ shareUrl: url, canShare: false });
    expect(await failure('member', 'stop_sharing_user_flow_audit', { auditId, confirm: 'Checkout' })).toMatch(
      /open to everyone/,
    );
  });

  it('returns failed step diagnostics and completed measurements through persisted MCP results', async () => {
    const scheduled = await ok('admin', 'schedule_user_flow_audit', { audit: definition });
    const auditId = String(scheduled['auditId']);
    const diagnostics = {
      stepIndex: 1,
      stepOrdinal: 2,
      lastSuccessfulStepIndex: 0,
      steps: [
        { stepIndex: 0, stepOrdinal: 1, stepType: 'navigate', timeoutMs: 10000, status: 'completed' },
        {
          stepIndex: 1,
          stepOrdinal: 2,
          stepType: 'click',
          timeoutMs: 10000,
          status: 'failed',
          selectors: [['#missing']],
        },
        { stepIndex: 2, stepOrdinal: 3, stepType: 'change', timeoutMs: 10000, status: 'skipped' },
      ],
      evidence: 'Step execution log only.',
    };
    await runtime.runPromise(
      Effect.gen(function* () {
        const repo = yield* AuditRepo;
        yield* repo.completeFailure(
          yield* Schema.decodeEffect(AuditRunIdSchema)(auditId),
          {
            name: 'ReplayExecutionError',
            message: 'Replay step timed out after 10000ms.',
            diagnostics,
            partialResult: {
              name: 'Journey',
              steps: [
                {
                  name: 'Home',
                  lhr: {
                    gatherMode: 'navigation',
                    finalDisplayedUrl: 'https://example.com/',
                    categories: { performance: { score: 0.93 } },
                    audits: {},
                  },
                },
              ],
            },
          },
          10000,
        );
      }),
    );
    const result = await ok('admin', 'get_user_flow_audit_result', { auditId });
    expect(result).toMatchObject({
      status: 'FAILURE',
      error: { name: 'ReplayExecutionError', diagnostics },
      partialResult: { steps: [{ name: 'Home', scores: { performance: 93 } }] },
    });
  });

  it('summarizes completed results for the agent', async () => {
    const scheduled = await ok('admin', 'schedule_user_flow_audit', { audit: { ...definition, title: 'Public' } });
    const auditId = String(scheduled['auditId']);
    expect(await failure('admin', 'get_user_flow_audit_result', { auditId })).toMatch(/poll get_audit_status/);
    const run = Schema.decodeSync(AuditRunIdSchema)(auditId);
    await runtime.runPromise(
      Effect.gen(function* () {
        const repo = yield* UserFlowAuditRepo;
        yield* repo.completeSuccess(
          run,
          [
            {
              type: 'lighthouse',
              flowResult: {
                steps: [
                  {
                    name: 'Home',
                    lhr: {
                      gatherMode: 'navigation',
                      finalDisplayedUrl: 'https://example.com/',
                      categories: {
                        performance: {
                          score: 0.42,
                          auditRefs: [
                            { id: 'largest-contentful-paint', group: 'metrics' },
                            { id: 'render-blocking-insight', group: 'insights' },
                            { id: 'image-delivery-insight', group: 'insights' },
                            { id: 'cache-insight', group: 'insights' },
                            { id: 'bootup-time', group: 'diagnostics' },
                          ],
                        },
                        accessibility: { score: 1 },
                      },
                      audits: {
                        'largest-contentful-paint': {
                          title: 'Largest Contentful Paint',
                          numericValue: 4200,
                          displayValue: '4.2 s',
                          score: 0.3,
                        },
                        'render-blocking-resources': {
                          title: 'Eliminate render-blocking resources',
                          score: 0.2,
                          displayValue: 'Potential savings of 900 ms',
                          details: { type: 'opportunity', overallSavingsMs: 900 },
                        },
                        'uses-text-compression': { title: 'Compression', score: 1, details: { type: 'opportunity' } },
                        // Lighthouse 13 insight and diagnostic audits: table details scored by metric savings.
                        'render-blocking-insight': {
                          title: 'Render blocking requests',
                          score: 0,
                          scoreDisplayMode: 'metricSavings',
                          displayValue: 'Est savings of 1,350 ms',
                          details: { type: 'table', headings: [], items: [] },
                          metricSavings: { FCP: 1350, LCP: 1200 },
                        },
                        'image-delivery-insight': {
                          title: 'Improve image delivery',
                          score: 0.5,
                          scoreDisplayMode: 'metricSavings',
                          details: { type: 'table', headings: [], items: [] },
                          metricSavings: { LCP: 0, FCP: 0 },
                        },
                        'cache-insight': {
                          title: 'Use efficient cache lifetimes',
                          score: 1,
                          scoreDisplayMode: 'metricSavings',
                          details: { type: 'table', headings: [], items: [] },
                          metricSavings: { LCP: 0, FCP: 0 },
                        },
                        'bootup-time': {
                          title: 'Reduce JavaScript execution time',
                          score: 0,
                          scoreDisplayMode: 'metricSavings',
                          displayValue: '2.1 s',
                          details: { type: 'table', headings: [], items: [] },
                          metricSavings: { TBT: 640 },
                        },
                      },
                    },
                  },
                ],
              },
              reportHtml: '<h1>Report</h1>',
            },
          ],
          1000,
        );
      }),
    );
    expect(await ok('member', 'get_user_flow_audit_result', { auditId })).toEqual({
      status: 'SUCCESS',
      url: `https://appspeed.dev/audits/user-flow/${auditId}`,
      traces: [],
      steps: [
        {
          name: 'Home',
          gatherMode: 'navigation',
          url: 'https://example.com/',
          scores: { performance: 42, accessibility: 100, 'best-practices': null, seo: null },
          metrics: [
            {
              id: 'largest-contentful-paint',
              title: 'Largest Contentful Paint',
              value: 4200,
              displayValue: '4.2 s',
              score: 0.3,
            },
          ],
          opportunities: [
            {
              id: 'render-blocking-insight',
              title: 'Render blocking requests',
              displayValue: 'Est savings of 1,350 ms',
              score: 0,
              savingsMs: 1350,
              metricSavings: { FCP: 1350, LCP: 1200 },
            },
            {
              id: 'render-blocking-resources',
              title: 'Eliminate render-blocking resources',
              displayValue: 'Potential savings of 900 ms',
              score: 0.2,
              savingsMs: 900,
              metricSavings: {},
            },
            {
              id: 'bootup-time',
              title: 'Reduce JavaScript execution time',
              displayValue: '2.1 s',
              score: 0,
              savingsMs: 640,
              metricSavings: { TBT: 640 },
            },
            {
              id: 'image-delivery-insight',
              title: 'Improve image delivery',
              displayValue: null,
              score: 0.5,
              savingsMs: 0,
              metricSavings: { LCP: 0, FCP: 0 },
            },
          ],
        },
      ],
    });
    expect(await ok('member', 'get_user_flow_audit', { auditId })).toMatchObject({
      status: 'COMPLETE',
      audit: { title: 'Public' },
    });
  });

  it('manages workspaces with the account role and requires confirmation for destructive actions', async () => {
    expect(await failure('member', 'create_project', { workspaceId: workspaceA, name: 'Blog' })).toMatch(
      /do not have access/,
    );
    const created = await ok('admin', 'create_project', { workspaceId: workspaceA, name: 'Blog' });
    const projectId = String(created['id']);
    expect(await failure('admin', 'delete_project', { workspaceId: workspaceA, projectId, confirm: 'Docs' })).toMatch(
      /confirm does not match the project name/,
    );
    expect((await db.query('SELECT id FROM projects WHERE id=$1', [projectId])).rows).toHaveLength(1);
    await ok('admin', 'delete_project', { workspaceId: workspaceA, projectId, confirm: ' blog ' });
    expect((await db.query('SELECT id FROM projects WHERE id=$1', [projectId])).rows).toHaveLength(0);
    expect(await failure('admin', 'rename_workspace', { workspaceId: 'not-an-id', name: 'X' })).toMatch(
      /Invalid renameWorkspace request/,
    );
    await ok('admin', 'invite_member', { workspaceId: workspaceA, email: 'new@example.com', role: 'member' });
    const overview = await ok('admin', 'get_workspaces');
    const invitation = (overview['workspaces'] as Array<{ invitations: Array<{ id: string; email: string }> }>)[0]
      ?.invitations[0];
    expect(invitation?.email).toBe('new@example.com');
    await ok('admin', 'revoke_invitation', {
      workspaceId: workspaceA,
      invitationId: invitation?.id,
      confirm: 'new@example.com',
    });
  });

  it('serves the sessionless 2026-07-28 protocol', async () => {
    const response = await post(
      'member',
      {
        jsonrpc: '2.0',
        id: ++id,
        method: 'tools/call',
        params: {
          name: 'get_workspaces',
          arguments: {},
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientCapabilities': {},
            'io.modelcontextprotocol/clientInfo': { name: 'openai-mcp', version: '1.0.0' },
          },
        },
      },
      { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call', 'Mcp-Name': 'get_workspaces' },
    );
    const message = await read(response);
    expect(message.result?.isError, JSON.stringify(message)).toBe(false);
    expect(message.result.structuredContent).toMatchObject({ account: { id: 'member' } });
  });

  it('rejects an audit with Lighthouse steps and traces, but still returns one that was stored before', async () => {
    const mixed = {
      title: 'Both types',
      device: 'mobile',
      steps: [
        { type: 'customStep', step: 'snapshot' },
        { type: 'customStep', step: 'startTrace' },
        { type: 'customStep', step: 'stopTrace' },
      ],
    } as const;
    await expect(
      call('admin', 'schedule_user_flow_audit', { audit: mixed }).then((result) => {
        if (result.isError) throw new Error(result.content[0]?.text);
      }),
    ).rejects.toThrow('Step 2: Lighthouse steps and traces need separate audits');

    const auditId = await runtime.runPromise(
      Effect.gen(function* () {
        const scheduler = yield* UserFlowAuditScheduler;
        return yield* scheduler.schedule(mixed);
      }),
    );
    expect(await ok('admin', 'get_user_flow_audit', { auditId })).toMatchObject({ audit: mixed });
  });

  describe('for the portal', () => {
    const portal = 'https://appspeed.dev/api/mcp';
    const origin = { Origin: 'https://appspeed.dev' };
    const listTools = async (request: Request) => {
      const response = await app.handler(request);
      expect(response.status).toBe(200);
      return Schema.decodeUnknownSync(Tools)((await readMcpResponse(response)).result).tools.map(({ name }) => name);
    };

    it('offers browser agents the same tools, once each', async () => {
      const inBrowser = await listTools(mcpRequest(portal, 'portal-session', 'tools/list', {}, origin));
      expect(inBrowser).toEqual(await listTools(mcpRequest(resource, 'member', 'tools/list')));
      expect(new Set(inBrowser).size).toBe(inBrowser.length);
    });

    it('accepts sessions and no OAuth tokens, while the public endpoint does the opposite', async () => {
      for (const token of [undefined, 'member', 'admin']) {
        const response = await app.handler(mcpRequest(portal, token, 'tools/list', {}, origin));
        expect(response.status).toBe(401);
        // Nothing invites an OAuth client to connect here.
        expect(response.headers.get('www-authenticate')).toBeNull();
      }
      expect((await app.handler(mcpRequest(resource, 'portal-session', 'tools/list'))).status).toBe(401);
    });

    it('answers only pages of the portal', async () => {
      const foreign = { Origin: 'https://example.com' };
      expect((await app.handler(mcpRequest(portal, 'portal-session', 'tools/list', {}, foreign))).status).toBe(403);
    });
  });
});
