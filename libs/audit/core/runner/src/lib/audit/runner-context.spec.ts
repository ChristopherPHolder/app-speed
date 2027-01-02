import { ConfigProvider, Effect } from 'effect';
import { launch } from 'puppeteer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserSettings, RunnerContext } from './runner-context';

vi.mock('puppeteer', () => ({ launch: vi.fn() }));

const target = () => ({ createCDPSession: async () => ({ on: vi.fn(), send: async () => undefined }) });
const page = { setUserAgent: vi.fn().mockResolvedValue(undefined) };
const open = RunnerContext({ defaultViewport: { width: 1, height: 1 }, userAgent: 'test' }).pipe(
  Effect.scoped,
  Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown({ RUNNER_HEADLESS: 'true' })),
);

describe('RunnerContext', () => {
  beforeEach(() => {
    vi.mocked(launch).mockReset();
    vi.mocked(launch).mockResolvedValue({
      pages: async () => [page],
      close: async () => undefined,
      once: vi.fn(),
      target,
    } as never);
  });

  it('launches the hosted runner without a sandbox and follows RUNNER_HEADLESS', async () => {
    await Effect.runPromise(open);
    expect(launch).toHaveBeenCalledWith(
      expect.objectContaining({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] }),
    );
  });

  it('lets the caller keep the sandbox and show the browser', async () => {
    await Effect.runPromise(open.pipe(Effect.provideService(BrowserSettings, { headless: false, sandbox: true })));
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({ headless: false, args: [] }));
  });

  it('fails with the reason when Chrome does not start', async () => {
    vi.mocked(launch).mockRejectedValue(new Error('Could not find Chrome'));
    const error = await Effect.runPromise(Effect.flip(open));
    expect(error).toMatchObject({ _tag: 'BrowserLaunchError', message: 'Could not find Chrome' });
  });

  it('kills Chrome when it does not close', async () => {
    const kill = vi.fn();
    vi.mocked(launch).mockResolvedValue({
      pages: async () => [page],
      close: () => Promise.reject(new Error('Protocol error')),
      once: vi.fn(),
      target,
      process: () => ({ kill }),
    } as never);
    await Effect.runPromise(open);
    expect(kill).toHaveBeenCalledWith('SIGKILL');
  });
});
