import { describe, expect, it } from 'vitest';
import { defaultConfig, desktopConfig, type Config } from 'lighthouse';
import { initializeConfig } from 'lighthouse/core/config/config.js';
import { experimentalNavigationConfig, INP_AUDIT_ID } from '../soft-navigation/audits';

const resolve = async (mode: 'navigation' | 'timespan', preset: Config, flags = {}) => {
  const { resolvedConfig } = await initializeConfig(mode, experimentalNavigationConfig(preset), flags);
  return {
    settings: resolvedConfig.settings,
    audits: resolvedConfig.audits?.map(({ implementation }) => implementation.meta.id) ?? [],
    performance: resolvedConfig.categories?.['performance'].auditRefs.map((ref) => ref.id) ?? [],
  };
};

describe('soft navigation audit configuration', () => {
  it.each([
    ['mobile', defaultConfig],
    ['desktop', desktopConfig],
  ])('reports INP next to the paint metrics of a %s navigation', async (_, preset) => {
    const { audits, performance } = await resolve('navigation', preset);
    const metrics = ['first-contentful-paint', 'largest-contentful-paint', INP_AUDIT_ID, 'soft-navigation'];
    expect(audits).toEqual(expect.arrayContaining(metrics));
    expect(performance).toEqual(expect.arrayContaining(metrics));
  });

  it('keeps the device settings of the preset', async () => {
    expect((await resolve('navigation', desktopConfig)).settings.formFactor).toBe('desktop');
    expect((await resolve('navigation', defaultConfig)).settings.formFactor).toBe('mobile');
  });

  it('reports INP but no paint metrics for a timespan', async () => {
    const { audits } = await resolve('timespan', defaultConfig);
    expect(audits).toContain(INP_AUDIT_ID);
    expect(audits).not.toContain('largest-contentful-paint');
  });

  it('respects explicit audit exclusions', async () => {
    const { audits } = await resolve('navigation', defaultConfig, { skipAudits: [INP_AUDIT_ID] });
    expect(audits).not.toContain(INP_AUDIT_ID);
  });
});
