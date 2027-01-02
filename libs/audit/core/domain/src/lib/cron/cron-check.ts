const HOUR_MS = 60 * 60 * 1000;

/** `PENDING` covers queued and running samples. */
export type SampleState = 'PENDING' | 'SUCCESS' | 'FAILURE';
export type CheckStep = 'WAIT' | 'START_SAMPLE' | 'SUCCEED' | 'FAIL';

/** How many samples of a check must succeed. */
export const majorityOf = (planned: number) => Math.ceil(planned / 2);

/**
 * What a check does next. Samples run one after another, and a check ends early once too many have failed for a
 * majority to succeed.
 */
export const nextCheckStep = (planned: number, samples: ReadonlyArray<SampleState>): CheckStep => {
  const count = (state: SampleState) => samples.filter((sample) => sample === state).length;
  if (planned - count('FAILURE') < majorityOf(planned)) return 'FAIL';
  if (count('PENDING') > 0) return 'WAIT';
  return samples.length < planned ? 'START_SAMPLE' : 'SUCCEED';
};

/**
 * The next time after `now` on the grid that `dueAt` and the interval define. Checks therefore keep their time of day,
 * and the ones that an outage missed are skipped instead of being caught up.
 */
export const nextDueAt = (dueAt: Date, intervalHours: number, now: Date): Date => {
  const interval = intervalHours * HOUR_MS;
  const elapsed = Math.floor((now.getTime() - dueAt.getTime()) / interval);
  return new Date(dueAt.getTime() + (Math.max(elapsed, 0) + 1) * interval);
};
