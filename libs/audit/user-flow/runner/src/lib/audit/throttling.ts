import type { Page } from 'puppeteer';
import type { Throttling } from '@app-speed/audit/core/domain';

const UNTHROTTLED: Throttling = { latencyMs: 0, downloadKbps: 0, uploadKbps: 0, cpuSlowdown: 1 };

/** Matches Lighthouse, so the same values slow a page down equally in a trace and in a Lighthouse step. */
const bytesPerSecond = (kbps: number) => (kbps === 0 ? -1 : Math.floor((kbps * 1024) / 8));

/** Without throttling, removes what an earlier Lighthouse step may have left on the page. */
export const throttlePage = async (
  page: Pick<Page, 'emulateNetworkConditions' | 'emulateCPUThrottling'>,
  { latencyMs, downloadKbps, uploadKbps, cpuSlowdown }: Throttling = UNTHROTTLED,
): Promise<void> => {
  await page.emulateNetworkConditions({
    latency: latencyMs,
    download: bytesPerSecond(downloadKbps),
    upload: bytesPerSecond(uploadKbps),
  });
  await page.emulateCPUThrottling(cpuSlowdown);
};
