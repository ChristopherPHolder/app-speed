import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { NodeHttpServer } from '@effect/platform-node';
import { AuditApiGroup, CronAuditApiGroup } from '@app-speed/audit/core/api-contract';
import { AuditGroupLive, CronAuditGroupLive, RunnerLifecycle } from '@app-speed/audit/core/api-runtime';
import {
  AuditRepo,
  CronAuditRepo,
  SqliteAuditHistoryRepoLive,
  SqliteAuditRepoLive,
  SqliteCronAuditRepoLive,
  SqliteDbClient,
  SqliteRecordPersistenceLive,
} from '@app-speed/audit/core/persistence';
import {
  SqliteUserFlowAuditRepoLive,
  SqliteUserFlowAuditSchedulerLive,
  UserFlowAuditRepo,
  UserFlowAuditScheduler,
} from '@app-speed/audit/user-flow/persistence';
import { Identity, SignInRequired } from '@app-speed/platform/identity';
import { makeWorkspaceSql, runWorkspaceTransaction, WorkspaceStore } from '@app-speed/workspace/api-runtime';
import { ConfigProvider, Effect, Layer, ManagedRuntime } from 'effect';
import { HttpRouter } from 'effect/http';
import { HttpApi, HttpApiBuilder } from 'effect/http-api';
import { TestClock } from 'effect/testing';

import { InstalledAuditFeaturesLive } from './http/InstalledAuditFeatures';
import { McpLive } from './mcp/Mcp';
import { mcpRequest, readMcpResponse, type McpToolResult } from './testing/mcp';

const workspace = '00000000-0000-4000-8000-000000000001';
const otherWorkspace = '00000000-0000-4000-8000-000000000002';
const shop = '00000000-0000-4000-8000-000000000003';
const docs = '00000000-0000-4000-8000-000000000004';
const elsewhere = '00000000-0000-4000-8000-000000000005';
const origin = 'https://appspeed.dev';
const accounts = ['admin', 'member', 'colleague', 'ungranted', 'other'];
const settings = { intervalHours: 6, samples: 3, pauseAfterFailures: 3 };

class TestApi extends HttpApi.make('api').add(AuditApiGroup).add(CronAuditApiGroup).prefix('/api') {}

const base = Layer.provideMerge(
  Layer.mergeAll(SqliteRecordPersistenceLive, SqliteCronAuditRepoLive),
  SqliteDbClient.live,
);
const repos = Layer.provideMerge(SqliteAuditHistoryRepoLive, Layer.provideMerge(SqliteAuditRepoLive, base));
const persistence = Layer.provideMerge(
  InstalledAuditFeaturesLive,
  Layer.provideMerge(SqliteUserFlowAuditRepoLive, Layer.provideMerge(SqliteUserFlowAuditSchedulerLive, repos)),
);

const flowResult = {
  steps: [
    {
      name: 'Open shop',
      lhr: {
        gatherMode: 'navigation',
        finalDisplayedUrl: 'https://example.com/',
        lighthouseVersion: '13.6.0',
        environment: { hostUserAgent: 'Mozilla/5.0 Chrome/152.0.0.0' },
        categories: { performance: { score: 0.7 } },
        audits: { 'largest-contentful-paint': { title: 'LCP', numericValue: 2400, score: 0.9 } },
      },
    },
  ],
};
const lighthouse = { type: 'lighthouse', flowResult, reportHtml: '<h1>Report</h1>' } as const;
const trace = { type: 'trace', name: 'Checkout', file: 'trace-1', sizeBytes: 1, durationMs: 1 } as const;

describe('Cron Audits over the API and MCP', () => {
  let db: PGlite;
  let directory: string;
  let runtime: ManagedRuntime.ManagedRuntime<Layer.Success<typeof persistence>, Layer.Error<typeof persistence>>;
  let app: { handler: (request: Request) => Promise<Response>; dispose: () => Promise<void> };
  let auditId: string;

  const addAudit = (
    title: string,
    outcome: 'scheduled' | 'failed' | readonly [typeof lighthouse | typeof trace] = [lighthouse],
    projectId: string | null = shop,
  ) =>
    runtime.runPromise(
      Effect.gen(function* () {
        const id = yield* (yield* UserFlowAuditScheduler).schedule(
          { title, device: 'mobile', steps: [{ type: 'customStep', step: 'snapshot' }] },
          projectId,
          { source: 'portal', accountId: 'member' },
        );
        if (outcome === 'failed')
          yield* (yield* AuditRepo).completeFailure(id, { name: 'Error', message: 'Step 2 failed.' }, 1);
        else if (outcome !== 'scheduled') yield* (yield* UserFlowAuditRepo).completeSuccess(id, outcome, 1);
        return id;
      }),
    );

  const request = async (
    method: string,
    path: string,
    account: string | undefined,
    body?: unknown,
    projectId: string | undefined = shop,
  ) => {
    const response = await app.handler(
      new Request(`${origin}/api/audits/${path}`, {
        method,
        headers: {
          ...(projectId ? { 'x-project-id': projectId } : {}),
          ...(account ? { Authorization: `Bearer ${account}` } : {}),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const create = async (account = 'member', source = auditId) => {
    const response = await request('POST', 'cron', account, { auditId: source, ...settings });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return String(response.body.cronAuditId);
  };
  const get = async (id: string, account = 'member') => (await request('GET', `cron/${id}`, account)).body;

  const call = async (account: string, name: string, args: Record<string, unknown> = {}): Promise<McpToolResult> => {
    const message = await readMcpResponse(
      await app.handler(
        mcpRequest(`${origin}/api/mcp`, account, 'tools/call', { name, arguments: args }, { Origin: origin }),
      ),
    );
    return message.result ?? expect.fail(JSON.stringify(message));
  };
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

  /** Completes one check after the other, each when it is due. `null` is a failed check. */
  const addChecks = (id: string, performances: ReadonlyArray<number | null>) =>
    runtime.runPromise(
      Effect.gen(function* () {
        const repo = yield* CronAuditRepo;
        for (const performance of performances) {
          const due = (yield* repo.get(id)) ?? expect.fail('Not found.');
          yield* TestClock.setTime(due.nextDueAt.getTime());
          expect(yield* repo.startDueCheck(id)).toBe(true);
          const [check] = yield* repo.listChecks(id, { limit: 1, before: null });
          yield* repo.completeCheck(
            check.id,
            performance === null
              ? { status: 'FAILURE' }
              : {
                  status: 'SUCCESS',
                  metrics: [
                    {
                      stepIndex: 0,
                      stepName: 'Open shop',
                      stepType: 'navigation',
                      metric: 'performance',
                      median: performance,
                      min: performance - 2,
                      max: performance + 2,
                      sampleCount: 3,
                    },
                  ],
                  representativeRunId: check.runs[0].runId,
                  lighthouseVersion: '13.6.0',
                  chromeVersion: '152.0.0.0',
                },
          );
        }
      }).pipe(Effect.provide(TestClock.layer())),
    );

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'cron-api-'));
    db = new PGlite();
    for (const migration of ['0004_workspaces_and_projects', '0005_workspace_logo'])
      await db.exec(await readFile(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
    for (const account of accounts)
      await db.query("INSERT INTO accounts(id,email,name,image_url) VALUES ($1,$1 || '@example.com',$1,'')", [account]);
    await db.query("INSERT INTO workspaces(id,name) VALUES ($1,'Agency'),($2,'Other')", [workspace, otherWorkspace]);
    await db.query(
      `INSERT INTO workspace_members(workspace_id,account_id,role) VALUES ($1,'admin','admin'),($1,'member','member'),
      ($1,'colleague','member'),($1,'ungranted','member'),($2,'other','admin')`,
      [workspace, otherWorkspace],
    );
    await db.query("INSERT INTO projects(id,workspace_id,name) VALUES ($1,$4,'Shop'),($2,$4,'Docs'),($3,$5,'Else')", [
      shop,
      docs,
      elsewhere,
      workspace,
      otherWorkspace,
    ]);
    await db.query(
      "INSERT INTO project_members(workspace_id,project_id,account_id) VALUES ($1,$2,'member'),($1,$2,'colleague')",
      [workspace, shop],
    );
    const config = Layer.succeed(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown({
        SQLITE_PATH: join(directory, 'audits.sqlite'),
        CRON_AUDIT_ACTIVE_LIMIT: '2',
        CLERK_AUTHORIZED_PARTIES: origin,
        PORTAL_URL: origin,
      }),
    );
    runtime = ManagedRuntime.make(persistence.pipe(Layer.provide(config)));
    const services = Layer.mergeAll(
      Layer.succeedContext(await runtime.context()),
      Layer.succeed(WorkspaceStore, { transaction: (use) => runWorkspaceTransaction(makeWorkspaceSql(db), use) }),
      Layer.succeed(Identity, {
        authenticate: (authorization) => {
          const id = authorization?.replace('Bearer ', '') ?? '';
          return accounts.includes(id)
            ? Effect.succeed({ id, email: `${id}@example.com`, name: id, imageUrl: '' })
            : Effect.fail(new SignInRequired({ message: 'Sign in required' }));
        },
        authenticateAgent: () => Effect.fail(new SignInRequired({ message: 'Not an OAuth token' })),
      }),
    );
    app = HttpRouter.toWebHandler(
      Layer.mergeAll(
        HttpApiBuilder.layer(TestApi).pipe(Layer.provide([AuditGroupLive, CronAuditGroupLive])),
        McpLive,
      ).pipe(
        HttpRouter.provideRequest(services),
        Layer.provide(services),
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
    auditId = await addAudit('Checkout');
  }, 30_000);
  afterEach(async () => {
    // The limit counts the active ones of the whole project.
    for (const { cronAuditId } of (await request('GET', 'cron', 'admin')).body)
      await request('DELETE', `cron/${cronAuditId}`, 'admin');
  });
  afterAll(async () => {
    await app?.dispose();
    await runtime?.dispose();
    await db?.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('repeats a successful audit with its journey', async () => {
    const id = await create();
    expect(await get(id)).toMatchObject({
      cronAuditId: id,
      title: 'Checkout',
      kind: 'user-flow',
      device: 'mobile',
      ...settings,
      status: 'ACTIVE',
      pauseReason: null,
      consecutiveFailures: 0,
      nextCheckAt: expect.any(String),
      lastCheck: null,
      steps: [],
      changes: [],
      canManage: true,
    });
    expect((await request('GET', 'cron', 'colleague')).body).toMatchObject([{ cronAuditId: id, canManage: false }]);
  });

  it('only repeats audits that are known to work and have values to chart', async () => {
    const sources = {
      failed: await addAudit('Broken', 'failed'),
      scheduled: await addAudit('Waiting', 'scheduled'),
      trace: await addAudit('Trace', [trace]),
      otherProject: await addAudit('Docs', [lighthouse], docs),
      public: await addAudit('Public', [lighthouse], null),
      unknown: '00000000-0000-4000-8000-0000000000aa',
      malformed: 'checkout',
    };
    const messages: Record<string, string> = {};
    for (const [name, source] of Object.entries(sources)) {
      const response = await request('POST', 'cron', 'member', { auditId: source, ...settings });
      expect(response.status, name).toBe(409);
      messages[name] = response.body.message;
    }
    expect(messages['failed']).toMatch(/succeeded/);
    expect(messages['scheduled']).toMatch(/succeeded/);
    expect(messages['trace']).toMatch(/no Lighthouse metrics/);
    for (const name of ['otherProject', 'public', 'unknown', 'malformed'])
      expect(messages[name]).toMatch(/does not exist in this project/);
    for (const invalid of [{ intervalHours: 0 }, { intervalHours: 1.5 }, { samples: 2 }, { pauseAfterFailures: 0 }])
      expect((await request('POST', 'cron', 'member', { auditId, ...settings, ...invalid })).status).toBe(400);
  });

  it('limits how many are active, and not how many are paused', async () => {
    const first = await create();
    await create();
    const refused = await request('POST', 'cron', 'member', { auditId, ...settings });
    expect(refused).toMatchObject({ status: 409, body: { message: expect.stringMatching(/already has 2 active/) } });
    expect((await request('POST', `cron/${first}/pause`, 'member')).status).toBe(204);
    expect(await get(first)).toMatchObject({ status: 'PAUSED', pauseReason: 'USER', nextCheckAt: null });
    await create();
    expect((await request('POST', `cron/${first}/resume`, 'member')).status).toBe(409);
  });

  it('is invisible without access to the project', async () => {
    const id = await create();
    const reads = ['cron', `cron/${id}`, `cron/${id}/series`, `cron/${id}/checks`];
    for (const path of reads) {
      for (const account of [undefined, 'ungranted', 'other'])
        expect((await request('GET', path, account)).status, `${path} as ${account}`).toBe(403);
      // Public View has no Cron Audits, and the ID alone opens nothing.
      expect((await request('GET', path, 'member', undefined, '')).status).toBe(409);
    }
    for (const path of reads.slice(1)) {
      expect((await request('GET', path, 'admin', undefined, docs)).status).toBe(404);
      expect((await request('GET', path, 'other', undefined, elsewhere)).status).toBe(404);
    }
    expect((await request('GET', 'cron/not-an-id', 'member')).status).toBe(404);
  });

  it('is changed only by its creator and workspace admins', async () => {
    const id = await create('member');
    const change = { settings: { ...settings, intervalHours: 1 } };
    const attempts = [
      ['PATCH', `cron/${id}`, change],
      ['POST', `cron/${id}/pause`],
      ['POST', `cron/${id}/resume`],
      ['DELETE', `cron/${id}`],
    ] as const;
    for (const [method, path, body] of attempts) {
      expect(await request(method, path, 'colleague', body)).toMatchObject({
        status: 409,
        body: { message: expect.stringMatching(/Only workspace admins and the creator/) },
      });
      expect((await request(method, path, 'ungranted', body)).status).toBe(403);
      expect((await request(method, path, 'admin', body, docs)).status).toBe(404);
    }
    expect(await get(id)).toMatchObject({ status: 'ACTIVE', intervalHours: 6 });
    for (const [method, path, body] of attempts) expect((await request(method, path, 'admin', body)).status).toBe(204);
    expect((await request('GET', `cron/${id}`, 'admin')).status).toBe(404);
  });

  it('replaces the journey and keeps the earlier values', async () => {
    const id = await create();
    await addChecks(id, [70]);
    const repaired = await addAudit('Checkout, repaired');
    expect((await request('PATCH', `cron/${id}`, 'member', { auditId: repaired })).status).toBe(204);
    expect(await get(id)).toMatchObject({ title: 'Checkout, repaired', ...settings });
    expect((await request('GET', `cron/${id}/series`, 'member')).body.points).toHaveLength(1);
    const broken = await addAudit('Broken', 'failed');
    expect((await request('PATCH', `cron/${id}`, 'member', { auditId: broken })).status).toBe(409);
    expect(await get(id)).toMatchObject({ title: 'Checkout, repaired' });
  });

  it('returns values over time with gaps for failed checks, and what changed', async () => {
    const id = await create();
    expect((await request('GET', `cron/${id}/series`, 'member')).status).toBe(409);
    await addChecks(id, [70, 71, 69, 70, null, 72, 70, 71, 69, 70, 71, 70, 40, 41]);
    const { status, body } = await request('GET', `cron/${id}/series?days=7`, 'member');
    expect(status).toBe(200);
    expect(body.step).toEqual({ stepIndex: 0, stepName: 'Open shop', stepType: 'navigation' });
    expect(body.points).toHaveLength(14);
    expect(body.points[4]).toMatchObject({ status: 'FAILURE', values: {} });
    expect(body.points[13]).toMatchObject({
      status: 'SUCCESS',
      values: { performance: { median: 41, min: 39, max: 43, sampleCount: 3 } },
    });
    expect(body.trends).toMatchObject([{ metric: 'performance', unit: 'score', change: 'DOWN' }]);
    expect((await get(id)).changes).toMatchObject([
      { stepName: 'Open shop', metric: 'performance', direction: 'DOWN' },
    ]);

    expect((await request('GET', `cron/${id}/series?step=7`, 'member')).body.message).toMatch(/no measured step 7/);
    expect((await request('GET', `cron/${id}/series?days=8`, 'member')).status).toBe(400);
  });

  it('pages through the checks', async () => {
    const id = await create();
    await addChecks(
      id,
      Array.from({ length: 25 }, (_, index) => 60 + index),
    );
    const first = (await request('GET', `cron/${id}/checks`, 'member')).body;
    expect(first.items).toHaveLength(20);
    const second = (await request('GET', `cron/${id}/checks?cursor=${encodeURIComponent(first.nextCursor)}`, 'member'))
      .body;
    expect(second).toMatchObject({ items: { length: 5 }, nextCursor: null });
    const ids = [...first.items, ...second.items].map(({ checkId }) => checkId);
    expect(new Set(ids).size).toBe(25);
    expect((await request('GET', `cron/${id}/checks?cursor=yesterday`, 'member')).status).toBe(409);
  });

  it('keeps the runs out of the history until they are asked for', async () => {
    const id = await create();
    await runtime.runPromise(Effect.flatMap(CronAuditRepo, (repo) => repo.startDueCheck(id)));
    const run = (await get(id)).lastCheck.runs[0].auditId;
    const history = async (query = '') =>
      (await request('GET', `history?limit=100${query}`, 'member')).body.items as Array<Record<string, unknown>>;
    expect((await history()).map((item) => item['auditId'])).not.toContain(run);
    expect((await history('&cron=include')).find((item) => item['auditId'] === run)).toMatchObject({ cronAuditId: id });

    const listed = async (args = {}) =>
      (await ok('member', 'list_audits', { projectId: shop, limit: 100, ...args }))['items'];
    expect(JSON.stringify(await listed())).not.toContain(run);
    expect(JSON.stringify(await listed({ includeCronAudits: true }))).toContain(run);
  });

  it('lets an agent do everything that the portal can', async () => {
    const created = await ok('member', 'create_cron_audit', { projectId: shop, auditId, intervalHours: 12 });
    const target = { projectId: shop, cronAuditId: String(created['cronAuditId']) };
    const url = `${origin}/audits/cron/${target.cronAuditId}?projectId=${shop}`;
    expect(created).toEqual({
      cronAuditId: target.cronAuditId,
      url,
      intervalHours: 12,
      samples: 3,
      pauseAfterFailures: 3,
      runsPerMonth: 183,
    });
    expect(await ok('colleague', 'list_cron_audits', { projectId: shop })).toMatchObject({
      items: [{ cronAuditId: target.cronAuditId, url, canManage: false }],
      url: `${origin}/audits/cron?projectId=${shop}`,
    });

    // Runs say who set them up.
    await runtime.runPromise(Effect.flatMap(CronAuditRepo, (repo) => repo.startDueCheck(target.cronAuditId)));
    const { items } = await ok('member', 'list_audits', { projectId: shop, limit: 100, includeCronAudits: true });
    expect(items).toContainEqual(expect.objectContaining({ source: 'mcp', clientName: 'Browser agent' }));

    // Settings that are not passed stay as they are.
    await ok('member', 'update_cron_audit', { ...target, samples: 5 });
    expect(await ok('member', 'get_cron_audit', target)).toMatchObject({
      intervalHours: 12,
      samples: 5,
      pauseAfterFailures: 3,
      checks: { items: [{ status: 'RUNNING' }], nextCursor: null },
      url,
    });
    await ok('member', 'pause_cron_audit', target);
    expect(await ok('member', 'get_cron_audit', target)).toMatchObject({ status: 'PAUSED', pauseReason: 'USER' });
    await ok('admin', 'resume_cron_audit', target);
    expect(await ok('member', 'get_cron_audit', target)).toMatchObject({ status: 'ACTIVE', pauseReason: null });

    await addChecks(
      target.cronAuditId,
      Array.from({ length: 70 }, () => 70),
    );
    const series = await ok('member', 'get_cron_audit_series', { ...target, days: 90, metrics: ['performance'] });
    expect(series).toMatchObject({ points: { length: 60 }, omittedPoints: 10, trends: [{ metric: 'performance' }] });
    expect(await ok('member', 'get_cron_audit_series', { ...target, metrics: ['seo'] })).toMatchObject({ trends: [] });

    expect(await failure('member', 'delete_cron_audit', { ...target, confirm: 'Cart' })).toMatch(
      /^confirm does not match the title\.(?!.*Checkout)/,
    );
    expect(await failure('colleague', 'delete_cron_audit', { ...target, confirm: 'Checkout' })).toMatch(
      /Only workspace admins/,
    );
    expect(await ok('member', 'get_cron_audit', target)).toMatchObject({ title: 'Checkout' });
    await ok('member', 'delete_cron_audit', { ...target, confirm: ' checkout ' });
    expect(await failure('member', 'get_cron_audit', target)).toMatch(/does not exist/);
  });

  it('gives agents no more access than their account has', async () => {
    const target = { projectId: shop, cronAuditId: await create() };
    const calls: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
      ['list_cron_audits', {}],
      ['get_cron_audit', {}],
      ['get_cron_audit_series', {}],
      ['create_cron_audit', { auditId }],
      ['update_cron_audit', { samples: 1 }],
      ['pause_cron_audit', {}],
      ['resume_cron_audit', {}],
      ['delete_cron_audit', { confirm: 'Checkout' }],
    ];
    for (const [name, args] of calls) {
      expect(await failure('ungranted', name, { ...target, ...args }), name).toMatch(/do not have access/);
      if (name !== 'list_cron_audits')
        expect(await failure('admin', name, { ...target, ...args, projectId: docs }), name).toMatch(/does not exist/);
    }
    expect(await get(target.cronAuditId)).toMatchObject({ status: 'ACTIVE', ...settings });
  });
});
