import { ConfigProvider, Effect, Fiber } from 'effect';
import { TestClock } from 'effect/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditExecutor } from '../audit/audit-executor';
import { completeAuditRun } from './control-plane.effect';
import { processQueue } from './process-queue';

const { claims } = vi.hoisted(() => ({ claims: [] as unknown[] }));

vi.mock('./control-plane.effect', async () => {
  const { Effect } = await import('effect');
  return {
    claimNextAudit: Effect.sync(() => claims.shift() ?? null),
    completeAuditRun: vi.fn(),
    requestRunnerTermination: () => Effect.succeed(true),
    sendRunnerHeartbeat: () => Effect.void,
  };
});

const claim = (auditId: string) => ({ auditId, kind: 'user-flow', definition: {} });
const complete = vi.mocked(completeAuditRun);
const reported = () => complete.mock.calls.map(([auditId, , result]) => [auditId, result]);

const runQueue = (execute: (auditId: string) => Effect.Effect<unknown, unknown>) =>
  Effect.gen(function* () {
    const queue = yield* Effect.forkChild(processQueue as Effect.Effect<void, unknown, AuditExecutor>);
    yield* TestClock.adjust('30 minutes');
    yield* Fiber.join(queue);
  }).pipe(
    Effect.provideService(AuditExecutor, { execute: ({ auditId }) => execute(auditId) }),
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown({ RUNNER_AUDIT_TIMEOUT_MS: '60000' }),
    ),
    Effect.provide(TestClock.layer()),
    Effect.runPromise,
  );

describe('processQueue', () => {
  beforeEach(() => {
    claims.length = 0;
    complete.mockReset();
    complete.mockReturnValue(Effect.void as ReturnType<typeof completeAuditRun>);
  });

  it('fails an audit that never finishes and continues with the next one', async () => {
    claims.push(claim('stuck'), claim('next'));
    await runQueue((auditId) => (auditId === 'stuck' ? Effect.never : Effect.succeed('result')));

    expect(reported()).toEqual([
      ['stuck', { status: 'FAILURE', error: expect.objectContaining({ name: 'AuditTimeoutError' }) }],
      ['next', { status: 'SUCCESS', data: 'result' }],
    ]);
    expect(reported()[0]?.[1]).toMatchObject({ error: { message: expect.stringContaining('1m') } });
  });

  it('retries reporting a result while the API is unavailable', async () => {
    claims.push(claim('audit'));
    let attempts = 0;
    complete.mockReturnValue(
      Effect.suspend(() => (++attempts < 3 ? Effect.fail('unavailable') : Effect.void)) as never,
    );
    await runQueue(() => Effect.succeed('result'));

    expect(attempts).toBe(3);
    expect(reported()).toEqual([['audit', { status: 'SUCCESS', data: 'result' }]]);
  });

  it('fails the audit when its result cannot be stored', async () => {
    claims.push(claim('audit'));
    complete.mockImplementation(((_id: string, _kind: string, result: { status: string }) =>
      result.status === 'SUCCESS' ? Effect.fail('rejected') : Effect.void) as never);
    await runQueue(() => Effect.succeed('result'));

    expect(reported().at(-1)).toEqual([
      'audit',
      { status: 'FAILURE', error: expect.objectContaining({ name: 'AuditResultError' }) },
    ]);
  });

  it('keeps processing the queue when a run cannot be reported at all', async () => {
    claims.push(claim('lost'), claim('next'));
    complete.mockImplementation(((auditId: string) =>
      auditId === 'lost' ? Effect.fail('unavailable') : Effect.void) as never);
    await runQueue(() => Effect.succeed('result'));

    expect(reported().at(-1)).toEqual(['next', { status: 'SUCCESS', data: 'result' }]);
  });
});
