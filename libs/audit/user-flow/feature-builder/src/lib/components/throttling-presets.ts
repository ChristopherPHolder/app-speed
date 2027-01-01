import type { DeviceType, Throttling } from '@app-speed/audit/core/domain';
import type { MeasurementType } from '@app-speed/audit/user-flow/domain';

type ThrottlingPreset = { readonly id: string; readonly label: string; readonly throttling: Throttling };

export const NO_THROTTLING = 'none';

/** The networks of Chrome DevTools, except Slow 4G, which is what Lighthouse uses for mobile pages. */
export const THROTTLING_PRESETS: readonly ThrottlingPreset[] = [
  {
    id: NO_THROTTLING,
    label: 'No throttling',
    throttling: { latencyMs: 0, downloadKbps: 0, uploadKbps: 0, cpuSlowdown: 1 },
  },
  {
    id: 'fast-4g',
    label: 'Fast 4G, 4× slower CPU',
    throttling: { latencyMs: 165, downloadKbps: 8100, uploadKbps: 1350, cpuSlowdown: 4 },
  },
  {
    id: 'slow-4g',
    label: 'Slow 4G, 4× slower CPU',
    throttling: { latencyMs: 562.5, downloadKbps: 1475, uploadKbps: 675, cpuSlowdown: 4 },
  },
  {
    id: '3g',
    label: '3G, 6× slower CPU',
    throttling: { latencyMs: 2000, downloadKbps: 400, uploadKbps: 400, cpuSlowdown: 6 },
  },
];

/**
 * Says what an audit without throttling does. Lighthouse simulates the preset of the device and traces run at full
 * speed, so for an audit that only records traces there is no default: it is the same as the preset `none`.
 */
export const describeDefault = (device: DeviceType, measurements: readonly MeasurementType[]): string | null => {
  const lighthouse = measurements.includes('lighthouse');
  if (measurements.includes('trace')) return lighthouse ? 'Default (traces full speed, Lighthouse simulated)' : null;
  if (!lighthouse) return 'Default';
  return `Lighthouse default (${device === 'mobile' ? 'Slow 4G, 4× slower CPU' : '10 Mbps'})`;
};

export const findPreset = (throttling: Throttling): ThrottlingPreset | undefined =>
  THROTTLING_PRESETS.find(
    ({ throttling: preset }) =>
      preset.latencyMs === throttling.latencyMs &&
      preset.downloadKbps === throttling.downloadKbps &&
      preset.uploadKbps === throttling.uploadKbps &&
      preset.cpuSlowdown === throttling.cpuSlowdown,
  );
