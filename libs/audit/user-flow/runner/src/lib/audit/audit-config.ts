import { defaultConfig, desktopConfig } from 'lighthouse';

import { DEVICE_TYPE, DeviceSchema } from '@app-speed/audit/core/domain';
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
 * applied by Chrome instead, so Lighthouse observes the same slow page as the rest of the journey.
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

export const AuditConfig = Effect.fn('deviceConfig')(function* ({
  device: deviceType,
  ...audit
}: Pick<UserFlowAuditDefinition, 'device' | 'throttling' | 'timeout'>) {
  const devicePreset = lighthouseDevicePresets[deviceType];
  const settings = yield* Schema.decodeUnknownEffect(LighthouseRunnerSettingsSchema)(devicePreset.settings).pipe(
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
    lighthousePreset: experimentalNavigationConfig({
      ...devicePreset,
      settings: { ...devicePreset.settings, ...throttledSettings(audit) },
    }),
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
