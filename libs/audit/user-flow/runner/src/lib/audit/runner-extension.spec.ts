import { describe, expect, it, vi } from 'vitest';
import type { UserFlow } from 'lighthouse';
import type { Page } from 'puppeteer';
import { AUDIT_CUSTOM_STEP_TYPE } from '@app-speed/audit/core/domain';
import { LIGHTHOUSE_AUDIT_STEP_TYPE, TRACE_STEP_TYPE } from '@app-speed/audit/user-flow/domain';
import { UserFlowRunnerExtension } from './runner-extension';

const createFlow = () =>
  ({
    startNavigation: vi.fn().mockResolvedValue(undefined),
    endNavigation: vi.fn().mockResolvedValue(undefined),
    startTimespan: vi.fn().mockResolvedValue(undefined),
    endTimespan: vi.fn().mockResolvedValue(undefined),
    snapshot: vi.fn().mockResolvedValue(undefined),
  }) as unknown as UserFlow;
const createCdpClient = () => ({
  send: vi.fn().mockResolvedValue(undefined),
});
const createPage = (cdpClient = createCdpClient()) =>
  ({
    createCDPSession: vi.fn().mockResolvedValue(cdpClient),
    setCookie: vi.fn().mockResolvedValue(undefined),
    waitForNetworkIdle: vi.fn().mockResolvedValue(undefined),
  }) as unknown as Page;

const createTraces = () => ({
  start: vi.fn().mockResolvedValue(undefined),
  stop: vi.fn().mockResolvedValue(undefined),
});

const createExtension = (
  flow: UserFlow,
  page: Page = createPage(),
  timeout?: number,
  { traces = createTraces(), restoreThrottling = vi.fn().mockResolvedValue(undefined) } = {},
) =>
  new UserFlowRunnerExtension(
    {} as never,
    page,
    { flow, traces, restoreThrottling },
    timeout === undefined ? undefined : { timeout },
  );

describe('UserFlowRunnerExtension', () => {
  it('dispatches each supported custom step exhaustively', async () => {
    const flow = createFlow();
    const extension = createExtension(flow);

    await extension.runStep(
      {
        type: 'customStep',
        name: LIGHTHOUSE_AUDIT_STEP_TYPE.START_NAVIGATION,
        parameters: { name: 'Initial Navigation' },
      },
      {} as never,
    );
    await extension.runStep(
      {
        type: 'customStep',
        name: LIGHTHOUSE_AUDIT_STEP_TYPE.END_NAVIGATION,
        parameters: undefined,
      },
      {} as never,
    );
    await extension.runStep(
      {
        type: 'customStep',
        name: LIGHTHOUSE_AUDIT_STEP_TYPE.START_TIMESPAN,
        parameters: { name: 'Profile Load' },
      },
      {} as never,
    );
    await extension.runStep(
      {
        type: 'customStep',
        name: LIGHTHOUSE_AUDIT_STEP_TYPE.END_TIMESPAN,
        parameters: undefined,
      },
      {} as never,
    );
    await extension.runStep(
      {
        type: 'customStep',
        name: LIGHTHOUSE_AUDIT_STEP_TYPE.SNAPSHOT,
        parameters: { name: 'After Login' },
      },
      {} as never,
    );

    expect(flow.startNavigation).toHaveBeenCalledWith({ name: 'Initial Navigation' });
    expect(flow.endNavigation).toHaveBeenCalledWith();
    expect(flow.startTimespan).toHaveBeenCalledWith({ name: 'Profile Load' });
    expect(flow.endTimespan).toHaveBeenCalledWith();
    expect(flow.snapshot).toHaveBeenCalledWith({ name: 'After Login' });
  });

  it('records a trace between its start and stop steps', async () => {
    const traces = createTraces();
    const extension = createExtension(createFlow(), createPage(), undefined, { traces });

    await extension.runStep(
      { type: 'customStep', name: TRACE_STEP_TYPE.START_TRACE, parameters: { name: 'Home' } },
      {} as never,
    );
    expect(traces.start).toHaveBeenCalledWith('Home');
    expect(traces.stop).not.toHaveBeenCalled();

    await extension.runStep({ type: 'customStep', name: TRACE_STEP_TYPE.STOP_TRACE }, {} as never);
    expect(traces.stop).toHaveBeenCalledWith();
  });

  it('restores the throttling after each finished Lighthouse measurement', async () => {
    const restoreThrottling = vi.fn().mockResolvedValue(undefined);
    const extension = createExtension(createFlow(), createPage(), undefined, { restoreThrottling });
    const run = (name: string) => extension.runStep({ type: 'customStep', name }, {} as never);

    await run(LIGHTHOUSE_AUDIT_STEP_TYPE.START_NAVIGATION);
    expect(restoreThrottling).not.toHaveBeenCalled();
    await run(LIGHTHOUSE_AUDIT_STEP_TYPE.END_NAVIGATION);
    await run(LIGHTHOUSE_AUDIT_STEP_TYPE.SNAPSHOT);
    expect(restoreThrottling).toHaveBeenCalledTimes(2);
  });

  it('dispatches clearCache custom steps through the current page cache controls', async () => {
    const flow = createFlow();
    const cdpClient = createCdpClient();
    const page = createPage(cdpClient);
    const extension = createExtension(flow, page);

    await extension.runStep(
      {
        type: 'customStep',
        name: AUDIT_CUSTOM_STEP_TYPE.CLEAR_CACHE,
        parameters: undefined,
      },
      {} as never,
    );

    expect(page.createCDPSession).toHaveBeenCalledWith();
    expect(cdpClient.send).toHaveBeenCalledWith('Network.clearBrowserCache');
  });

  it('dispatches addCookie custom steps through page.setCookie', async () => {
    const flow = createFlow();
    const page = createPage();
    const extension = createExtension(flow, page);

    await extension.runStep(
      {
        type: 'customStep',
        name: AUDIT_CUSTOM_STEP_TYPE.ADD_COOKIE,
        parameters: {
          name: 'session',
          value: 'token',
          url: 'https://example.com/app',
          domain: '.example.com',
          path: '/',
          secure: true,
          httpOnly: true,
          sameSite: 'Strict',
        },
      },
      {} as never,
    );

    expect(page.setCookie).toHaveBeenCalledWith({
      name: 'session',
      value: 'token',
      url: 'https://example.com/app',
      domain: '.example.com',
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'Strict',
    });
  });

  it('dispatches waitForTime custom steps through a bounded delay', async () => {
    vi.useFakeTimers();

    try {
      const flow = createFlow();
      const extension = createExtension(flow);
      let completed = false;

      const result = extension
        .runStep(
          {
            type: 'customStep',
            name: AUDIT_CUSTOM_STEP_TYPE.WAIT_FOR_TIME,
            parameters: {
              seconds: 2,
            },
          },
          {} as never,
        )
        .then(() => {
          completed = true;
        });

      await vi.advanceTimersByTimeAsync(1999);
      expect(completed).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await expect(result).resolves.toBeUndefined();
      expect(completed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('dispatches waitForNetworkIdle through the current page with audit timeout inheritance', async () => {
    const page = createPage();
    const extension = createExtension(createFlow(), page, 12_000);

    await extension.runStep(
      {
        type: 'customStep',
        name: AUDIT_CUSTOM_STEP_TYPE.WAIT_FOR_NETWORK_IDLE,
        parameters: { idleTime: 750, concurrency: 2 },
      },
      {} as never,
    );

    expect(page.waitForNetworkIdle).toHaveBeenCalledWith({
      idleTime: 750,
      concurrency: 2,
      timeout: 12_000,
    });
  });

  it.each([5_000, 0])('lets waitForNetworkIdle step timeout %s override the audit timeout', async (timeout) => {
    const page = createPage();
    const extension = createExtension(createFlow(), page, 12_000);

    await extension.runStep(
      {
        type: 'customStep',
        name: AUDIT_CUSTOM_STEP_TYPE.WAIT_FOR_NETWORK_IDLE,
        parameters: { timeout },
      },
      {} as never,
    );

    expect(page.waitForNetworkIdle).toHaveBeenCalledWith({ timeout });
  });

  it('uses the audit default and propagates waitForNetworkIdle browser failures', async () => {
    const failure = new Error('network idle failed');
    const page = createPage();
    vi.mocked(page.waitForNetworkIdle).mockRejectedValue(failure);

    await expect(
      createExtension(createFlow(), page).runStep(
        {
          type: 'customStep',
          name: AUDIT_CUSTOM_STEP_TYPE.WAIT_FOR_NETWORK_IDLE,
          parameters: {},
        },
        {} as never,
      ),
    ).rejects.toThrow('network idle failed');
    expect(page.waitForNetworkIdle).toHaveBeenCalledWith({ timeout: 30_000 });
  });

  it('propagates browser failures for clearCache and addCookie custom steps', async () => {
    const flow = createFlow();
    const clearCacheClient = {
      send: vi.fn().mockRejectedValue(new Error('cache clear failed')),
    };
    const clearCacheExtension = createExtension(flow, {
      ...createPage(),
      createCDPSession: vi.fn().mockResolvedValue(clearCacheClient),
    } as unknown as Page);
    const addCookieExtension = createExtension(flow, {
      ...createPage(),
      setCookie: vi.fn().mockRejectedValue(new Error('cookie write failed')),
    } as unknown as Page);

    await expect(
      clearCacheExtension.runStep(
        {
          type: 'customStep',
          name: AUDIT_CUSTOM_STEP_TYPE.CLEAR_CACHE,
          parameters: undefined,
        },
        {} as never,
      ),
    ).rejects.toThrow('cache clear failed');

    await expect(
      addCookieExtension.runStep(
        {
          type: 'customStep',
          name: AUDIT_CUSTOM_STEP_TYPE.ADD_COOKIE,
          parameters: {
            name: 'session',
            value: 'token',
            url: 'https://example.com/app',
          },
        },
        {} as never,
      ),
    ).rejects.toThrow('cookie write failed');
  });

  it('rejects unsupported replay custom steps without the legacy generic fallback', async () => {
    const flow = createFlow();
    const extension = createExtension(flow);

    await expect(
      extension.runStep(
        {
          type: 'customStep',
          name: 'unsupportedStep',
          parameters: undefined,
        } as never,
        {} as never,
      ),
    ).rejects.toThrowError();

    await extension
      .runStep(
        {
          type: 'customStep',
          name: 'unsupportedStep',
          parameters: undefined,
        } as never,
        {} as never,
      )
      .catch((error: unknown) => {
        expect(String(error)).not.toContain('Unknown custom step type');
      });
  });
});
