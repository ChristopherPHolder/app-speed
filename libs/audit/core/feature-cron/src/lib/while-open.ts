import { type Signal, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { interval } from 'rxjs';

import type { CronAudit } from './api/cron-audit-api.service';

export const REFRESH_MS = 10_000;

/** The current time, updated while the page is open. Calls `tick` each time. Call it in an injection context. */
export const whileOpen = (tick: (now: number) => void): Signal<number> => {
  const now = signal(Date.now());
  interval(REFRESH_MS)
    .pipe(takeUntilDestroyed())
    .subscribe(() => {
      now.set(Date.now());
      tick(now());
    });
  return now.asReadonly();
};

/** Whether the next refresh may bring something new. Between two checks nothing happens. */
export const isCheckExpected = ({ lastCheck, nextCheckAt }: CronAudit, now: number) =>
  lastCheck?.status === 'RUNNING' || (nextCheckAt !== null && Date.parse(nextCheckAt) <= now);
