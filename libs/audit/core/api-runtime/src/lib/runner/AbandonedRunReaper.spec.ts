import { AuditRepo } from '@app-speed/audit/core/persistence';
import { ConfigProvider, Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';
import { describe, expect, it, vi } from 'vitest';

import { AbandonedRunReaperLive } from './AbandonedRunReaper.js';

describe('AbandonedRunReaper', () => {
  it('keeps failing runs that started before the limit, also after a check fails', async () => {
    const failAbandonedRuns = vi
      .fn()
      .mockReturnValueOnce(Effect.die(new Error('database unavailable')))
      .mockReturnValue(Effect.succeed(['run-1']));
    const repo = { failAbandonedRuns } as unknown as AuditRepo['Service'];

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* Layer.build(AbandonedRunReaperLive);
        yield* TestClock.adjust('1 hour');
      }).pipe(
        Effect.scoped,
        Effect.provideService(AuditRepo, repo),
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ AUDIT_ABANDONED_CHECK_INTERVAL_MS: '3600000' }),
        ),
        Effect.provide(TestClock.layer()),
      ),
    );

    expect(failAbandonedRuns).toHaveBeenCalledTimes(2);
    const [startedBefore, error] = failAbandonedRuns.mock.calls[1];
    expect(startedBefore).toEqual(new Date(45 * 60_000));
    expect(error).toMatchObject({ name: 'AuditAbandonedError', message: expect.any(String), stack: '' });
  });
});
