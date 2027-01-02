import { defaultConfig, desktopConfig } from 'lighthouse';

import { DEVICE_TYPE, DeviceSchema, type DeviceType } from '@app-speed/audit/core/domain';
import type { UserFlowAuditDefinition } from '@app-speed/audit/user-flow/domain';
import { Effect, Schema } from 'effect';
import { experimentalNavigationConfig } from '../soft-navigation/audits';
import { navigationWaits } from '../soft-navigation/flow';

export class InvalidDeviceConfigurationError extends Schema.TaggedError<InvalidDeviceConfigurationError>()(
  'InvalidDeviceConfigurationError',
  {
    deviceType: DeviceSchema,
    message: Schema.String,
    cause: Schema.instanceOf(Schema.SchemaError),
  },
) {}

const lighthouseDevicePresets = {
  [DEVICE_TYPE.MOBILE]: defaultConfig,
  [DEVICE_TYPE.DESKTOP]: desktopConfig,
} as const;

const LighthouseRunnerSettingsSchema = Schema.Struct({
  emulatedUserAgent: Schema.String,
  screenEmulation: Schema.Struct({
    disabled: Schema.Literal(false),
    width: Schema.Number,
    height: Schema.Number,
    deviceScaleFactor: Schema.Number,
    mobile: Schema.Boolean,
  }),
});

/**
 * Lighthouse simulates its preset on a page that loads at full speed. Throttling that was chosen for the audit is
 * applied by Chrome instead, so Lighthouse observes a page that is really slow.
 */
const throttledSettings = ({ throttling, timeout }: Pick<UserFlowAuditDefinition, 'throttling' | 'timeout'>) =>
  throttling
    ? {
        throttlingMethod: 'devtools' as const,
        throttling: {
          rttMs: throttling.latencyMs,
          throughputKbps: throttling.downloadKbps,
          requestLatencyMs: throttling.latencyMs,
          downloadThroughputKbps: throttling.downloadKbps,
          uploadThroughputKbps: throttling.uploadKbps,
          cpuSlowdownMultiplier: throttling.cpuSlowdown,
        },
        ...navigationWaits(timeout),
      }
    : {};

export const lighthouseConfig = ({
  device,
  ...audit
}: Pick<UserFlowAuditDefinition, 'device' | 'throttling' | 'timeout'>) => {
  const devicePreset = lighthouseDevicePresets[device];
  return experimentalNavigationConfig({
    ...devicePreset,
    settings: { ...devicePreset.settings, ...throttledSettings(audit) },
  });
};

/** How the browser presents itself. Trace audits use the devices of Lighthouse too. */
export const DeviceConfig = Effect.fn('deviceConfig')(function* (deviceType: DeviceType) {
  const { settings: preset } = lighthouseDevicePresets[deviceType];
  const settings = yield* Schema.decodeUnknownEffect(LighthouseRunnerSettingsSchema)(preset).pipe(
    Effect.mapError(
      (cause) =>
        new InvalidDeviceConfigurationError({
          deviceType,
          message: `Invalid lighthouse device configuration for ${deviceType}`,
          cause,
        }),
    ),
  );

  return {
    userAgent: settings.emulatedUserAgent,
    defaultViewport: {
      width: settings.screenEmulation.width,
      height: settings.screenEmulation.height,
      deviceScaleFactor: settings.screenEmulation.deviceScaleFactor,
      isMobile: settings.screenEmulation.mobile,
      hasTouch: settings.screenEmulation.mobile,
    },
  };
});
