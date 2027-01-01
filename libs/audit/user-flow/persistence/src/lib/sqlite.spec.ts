import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigProvider, Effect, Layer, Schema } from 'effect';
import { describe, expect, it } from 'vitest';
import {
  AuditRepo,
  AuditHistoryRepo,
  AuditRunIdSchema,
  SqliteDbClient,
  SqliteAuditRepoLive,
  SqliteAuditHistoryRepoLive,
  SqliteRecordPersistenceLive,
  RecordPersistenceService,
} from '@app-speed/audit/core/persistence';
import { SqliteUserFlowAuditRepoLive } from './sqlite-repo';
import { SqliteUserFlowAuditSchedulerLive } from './sqlite-scheduler';
import { UserFlowAuditRepo } from './repo';
import { UserFlowAuditScheduler } from './scheduler';

const base = Layer.provideMerge(SqliteRecordPersistenceLive, SqliteDbClient.live);
const repos = Layer.provideMerge(SqliteAuditHistoryRepoLive, Layer.provideMerge(SqliteAuditRepoLive, base));
const live = Layer.provideMerge(
  SqliteUserFlowAuditRepoLive,
  Layer.provideMerge(SqliteUserFlowAuditSchedulerLive, repos),
);
const definition = {
  title: 'Checkout',
  device: 'mobile',
  steps: [{ type: 'customStep', step: 'snapshot' }],
} as const;

describe('SQLite persistence', () => {
  it('persists scheduling, claims, JSON/HTML, failure and filtered history across reopening', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'audit-sqlite-'));
    const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof live>>) =>
      Effect.runPromise(
        effect.pipe(
          Effect.provide(live),
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromUnknown({ SQLITE_PATH: join(directory, 'audit.sqlite') }),
          ),
        ),
      );
    try {
      const id = await run(
        Effect.gen(function* () {
          const scheduler = yield* UserFlowAuditScheduler;
          const repo = yield* AuditRepo;
          const userFlow = yield* UserFlowAuditRepo;
          const first = yield* scheduler.schedule(definition);
          const privateRun = yield* scheduler.schedule({ ...definition, title: 'Private' }, 'project-a');
          const otherRun = yield* scheduler.schedule({ ...definition, title: 'Other' }, 'project-b', {
            source: 'mcp',
            accountId: 'account-b',
            clientId: 'https://chatgpt.com/oauth/client.json',
            clientName: 'ChatGPT',
          });
          const history = yield* AuditHistoryRepo;
          const filters = { limit: 100, cursor: null, status: null, kind: null };
          expect((yield* history.listRunsPage(filters)).items.map((run) => run.id)).toEqual([first]);
          expect(
            (yield* history.listRunsPage({ ...filters, projectId: 'project-a' })).items.map((run) => run.id),
          ).toEqual([privateRun]);
          expect(
            (yield* history.listRunsPage({ ...filters, projectId: 'project-b' })).items.map((run) => run.id),
          ).toEqual([otherRun]);
          expect((yield* repo.getRunById(privateRun))?.projectId).toBe('project-a');
          expect(yield* repo.getRunById(privateRun)).toMatchObject({
            source: 'portal',
            clientName: null,
            createdBy: null,
          });
          expect(yield* repo.getRunById(otherRun)).toMatchObject({
            source: 'mcp',
            clientName: 'ChatGPT',
            createdBy: 'account-b',
          });
          expect((yield* history.listRunsPage({ ...filters, projectId: 'project-b' })).items[0]).toMatchObject({
            source: 'mcp',
            clientName: 'ChatGPT',
          });
          const traced = yield* scheduler.schedule(
            {
              ...definition,
              steps: [
                ...definition.steps,
                { type: 'customStep', step: 'startTrace' },
                { type: 'customStep', step: 'stopTrace' },
              ],
            },
            'project-a',
          );
          const measuring = (measurementType: string) =>
            Effect.map(history.listRunsPage({ ...filters, projectId: 'project-a', measurementType }), ({ items }) =>
              items.map((run) => run.id).toSorted(),
            );
          expect(yield* measuring('trace')).toEqual([traced]);
          expect(yield* measuring('lighthouse')).toEqual([privateRun, traced].toSorted());
          expect(yield* measuring('race')).toEqual([]);
          yield* repo.completeFailure(traced, { message: 'fixture' }, 0);
          // Finish scoped fixtures so the queue assertions below still exercise public runs.
          yield* repo.completeFailure(privateRun, { message: 'fixture' }, 0);
          yield* repo.completeFailure(otherRun, { message: 'fixture' }, 0);
          const second = yield* scheduler.schedule({ ...definition, title: 'Second' });
          expect(yield* repo.getQueuePosition(second)).toBe(1);
          expect((yield* repo.claimNextRun())?.id).toBe(first);
          const saved = yield* repo.getRunById(first);
          if (!saved) throw new Error('Scheduled run missing');
          expect(yield* userFlow.getDefinition(saved.templateId)).toEqual(definition);
          yield* userFlow.completeSuccess(
            first,
            [{ type: 'lighthouse', flowResult: { score: 0.93 }, reportHtml: '<h1>report</h1>' }],
            123.4,
          );
          const duplicate = yield* Effect.exit(
            userFlow.completeSuccess(
              first,
              [{ type: 'lighthouse', flowResult: { overwritten: true }, reportHtml: 'wrong' }],
              1,
            ),
          );
          expect(duplicate._tag).toBe('Failure');
          expect((yield* repo.claimNextRun())?.id).toBe(second);
          yield* repo.completeFailure(second, { message: 'failure' }, 50);
          expect(yield* repo.claimNextRun()).toBeNull();
          const scheduled = yield* Effect.forEach(Array.from({ length: 8 }), () => scheduler.schedule(definition));
          const claimed = yield* Effect.all(
            Array.from({ length: 8 }, () => repo.claimNextRun()),
            { concurrency: 'unbounded' },
          );
          expect(new Set(claimed.map((run) => run?.id)).size).toBe(8);
          expect(claimed.every((run) => run && scheduled.includes(run.id))).toBe(true);
          return first;
        }),
      );
      await run(
        Effect.gen(function* () {
          const repo = yield* UserFlowAuditRepo;
          expect(yield* repo.getResultByRunId(id)).toEqual({
            status: 'SUCCESS',
            results: [{ type: 'lighthouse', flowResult: { score: 0.93 }, reportHtml: '<h1>report</h1>' }],
          });
          const history = yield* AuditHistoryRepo;
          const page = yield* history.listRunsPage({
            search: 'check',
            outcome: 'SUCCESS',
            limit: 1,
            cursor: null,
            status: null,
            kind: null,
          });
          expect(page.items.map((item) => item.id)).toEqual([id]);
          expect(page.items[0]?.measurementTypes).toEqual(['lighthouse']);
          const missing = yield* Schema.decodeUnknownEffect(AuditRunIdSchema)('missing');
          expect(yield* repo.getResultByRunId(missing)).toBeNull();
          const records = yield* RecordPersistenceService;
          expect(yield* records.get(records.makeRecordKey('missing-record'))).toBeNull();
          const key = records.makeRecordKey('overwrite');
          yield* records.put(key, 'old');
          yield* records.put(key, 'new');
          expect(yield* records.get(key)).toBe('new');
        }),
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('keeps the order of traces and Lighthouse results', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'audit-traces-'));
    const trace = { type: 'trace', name: 'Home', file: 'file-1', sizeBytes: 10, durationMs: 20 } as const;
    const lighthouse = { type: 'lighthouse', flowResult: { score: 1 }, reportHtml: '<h1>report</h1>' } as const;
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const scheduler = yield* UserFlowAuditScheduler;
          const userFlow = yield* UserFlowAuditRepo;
          const mixed = yield* scheduler.schedule(definition);
          yield* userFlow.completeSuccess(mixed, [trace, lighthouse, { ...trace, incomplete: true }], 1);
          expect(yield* userFlow.getResultByRunId(mixed)).toEqual({
            status: 'SUCCESS',
            results: [trace, lighthouse, { ...trace, incomplete: true }],
          });

          const traceOnly = yield* scheduler.schedule(definition);
          yield* userFlow.completeSuccess(traceOnly, [trace], 1);
          expect(yield* userFlow.getResultByRunId(traceOnly)).toEqual({ status: 'SUCCESS', results: [trace] });
        }).pipe(
          Effect.provide(live),
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromUnknown({ SQLITE_PATH: join(directory, 'audit.sqlite') }),
          ),
        ),
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('fails abandoned runs and leaves recent, queued and finished runs alone', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'audit-abandoned-'));
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const scheduler = yield* UserFlowAuditScheduler;
          const repo = yield* AuditRepo;
          const userFlow = yield* UserFlowAuditRepo;
          const finished = yield* scheduler.schedule(definition);
          yield* repo.claimNextRun();
          yield* userFlow.completeSuccess(finished, [{ type: 'lighthouse', flowResult: {}, reportHtml: '' }], 1);
          const running = yield* scheduler.schedule(definition);
          yield* repo.claimNextRun();
          const queued = yield* scheduler.schedule(definition);
          const error = { name: 'AuditAbandonedError', message: 'stopped', stack: '' };

          expect(yield* repo.failAbandonedRuns(new Date(0), error)).toEqual([]);
          expect((yield* repo.getRunById(running))?.status).toBe('IN_PROGRESS');

          const later = new Date(Date.now() + 60_000);
          expect(yield* repo.failAbandonedRuns(later, error)).toEqual([running]);
          expect((yield* repo.getRunById(running))?.status).toBe('COMPLETE');
          expect(yield* repo.getResultByRunId(running)).toMatchObject({ status: 'FAILURE', error });
          expect((yield* repo.getRunById(queued))?.status).toBe('SCHEDULED');
          expect((yield* repo.getResultByRunId(finished))?.status).toBe('SUCCESS');

          // A runner that reports late cannot replace the recorded failure.
          const late = yield* Effect.exit(
            userFlow.completeSuccess(running, [{ type: 'lighthouse', flowResult: {}, reportHtml: '' }], 1),
          );
          expect(late._tag).toBe('Failure');
          expect((yield* repo.getResultByRunId(running))?.status).toBe('FAILURE');
        }).pipe(
          Effect.provide(live),
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromUnknown({ SQLITE_PATH: join(directory, 'audit.sqlite') }),
          ),
        ),
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
