import type { Page } from 'puppeteer';
import type { Throttling } from '@app-speed/audit/core/domain';

/** Matches Lighthouse, so the same values slow a page down equally in a trace audit and in a Lighthouse audit. */
const bytesPerSecond = (kbps: number) => (kbps === 0 ? -1 : Math.floor((kbps * 1024) / 8));

/** For trace audits. Lighthouse throttles the page itself. */
export const throttlePage = async (
  page: Pick<Page, 'emulateNetworkConditions' | 'emulateCPUThrottling'>,
  { latencyMs, downloadKbps, uploadKbps, cpuSlowdown }: Throttling,
): Promise<void> => {
  await page.emulateNetworkConditions({
    latency: latencyMs,
    download: bytesPerSecond(downloadKbps),
    upload: bytesPerSecond(uploadKbps),
  });
  await page.emulateCPUThrottling(cpuSlowdown);
};
