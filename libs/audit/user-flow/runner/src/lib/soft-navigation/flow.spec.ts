import { describe, expect, it, vi } from 'vitest';
import type { UserFlow } from 'lighthouse';
import { ExperimentalUserFlow, navigationPlan } from './flow';

type Flags = NonNullable<Parameters<UserFlow['navigate']>[1]>;

/** A flow whose navigations reach the interaction and then complete. */
async function recordedFlags(
  plan: ConstructorParameters<typeof ExperimentalUserFlow>[1],
  timeout?: number,
  flags?: Flags,
) {
  const navigate = vi.fn(async (requestor: () => Promise<void>, _flags: Flags) => requestor());
  const flow = new ExperimentalUserFlow({ navigate } as unknown as UserFlow, plan, timeout);
  await flow.startNavigation(flags);
  await flow.endNavigation();
  return navigate.mock.calls[0][1];
}

describe('navigation step settings', () => {
  it('observes a soft navigation under DevTools throttling and keeps the page state', async () => {
    expect(await recordedFlags(['soft-navigation'], 30_000, { name: 'Details' })).toEqual({
      name: 'Details',
      throttlingMethod: 'devtools',
      maxWaitForFcp: 30_000,
      maxWaitForLoad: 45_000,
      disableStorageReset: true,
    });
  });
  it('leaves page loads on the throttling of the preset, without INP', async () => {
    expect(await recordedFlags(['navigation'], 30_000, { name: 'Home', skipAudits: ['redirects'] })).toEqual({
      name: 'Home',
      skipAudits: ['redirects', 'interaction-to-next-paint'],
    });
  });
  it('extends the paint limit for a longer audit timeout only', async () => {
    expect((await recordedFlags(['soft-navigation'], 60_000)).maxWaitForFcp).toBe(60_000);
    expect((await recordedFlags(['soft-navigation'], 5_000)).maxWaitForFcp).toBe(30_000);
  });
  it('rejects a failed setup and allows another step', async () => {
    const navigate = vi.fn().mockRejectedValueOnce(new Error('Setup failed'));
    navigate.mockImplementation(async (requestor: () => Promise<void>) => requestor());
    const flow = new ExperimentalUserFlow({ navigate } as unknown as UserFlow);
    await expect(flow.startNavigation()).rejects.toThrow('Setup failed');
    await flow.startNavigation();
    await flow.endNavigation();
  });
});

describe('navigation planning', () => {
  it('keeps explicit URL navigation native and enables the experiment for an interaction without a toggle', () => {
    expect(
      navigationPlan({
        title: 'Journey',
        device: 'desktop',
        steps: [
          { type: 'customStep', name: 'startNavigation' },
          { type: 'navigate', url: 'https://example.com' },
          { type: 'customStep', name: 'endNavigation' },
          { type: 'customStep', name: 'startNavigation' },
          { type: 'click', offsetX: 1, offsetY: 1, selectors: [['#product']] },
          { type: 'customStep', name: 'endNavigation' },
        ],
      }),
    ).toEqual(['navigation', 'soft-navigation']);
  });
});
