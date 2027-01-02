import { Schema } from 'effect';

/** Odd numbers only, so that a check has one middle value and a clear majority. */
export const CRON_SAMPLE_OPTIONS = [1, 3, 5, 7] as const;
export const CRON_INTERVAL_HOURS = { minimum: 1, maximum: 168 } as const;
export const CRON_PAUSE_AFTER_FAILURES = { minimum: 1, maximum: 10 } as const;

export const CronSettingsSchema = Schema.Struct({
  intervalHours: Schema.Finite.check(Schema.isInt(), Schema.isBetween(CRON_INTERVAL_HOURS)).annotate({
    description: 'Hours between two checks: a whole number from 1 to 168.',
  }),
  samples: Schema.Literals(CRON_SAMPLE_OPTIONS).annotate({
    description:
      'Audit runs per check. The value of a check is the median of its runs, so more runs give steadier values.',
  }),
  pauseAfterFailures: Schema.Finite.check(Schema.isInt(), Schema.isBetween(CRON_PAUSE_AFTER_FAILURES)).annotate({
    description: 'The Cron Audit pauses itself after this many failed checks in a row, from 1 to 10.',
  }),
});
export type CronSettings = typeof CronSettingsSchema.Type;

export const DEFAULT_CRON_SETTINGS: CronSettings = { intervalHours: 6, samples: 3, pauseAfterFailures: 3 };

const HOURS_PER_MONTH = 730;

export const cronRunsPerMonth = ({ intervalHours, samples }: CronSettings) =>
  Math.round((HOURS_PER_MONTH / intervalHours) * samples);

/** Hours between the first failed check and the pause that follows when none succeeds in between. */
export const hoursUntilPause = ({ intervalHours, pauseAfterFailures }: CronSettings) =>
  intervalHours * (pauseAfterFailures - 1);
