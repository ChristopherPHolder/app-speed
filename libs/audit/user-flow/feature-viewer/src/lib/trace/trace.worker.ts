/// <reference lib="webworker" />

import { analyzeTrace } from './analyze-trace';
import type { TraceMessage } from './trace-message';
import { readTraceEvents } from './read-trace-events';

const analyze = async (file: Blob): Promise<TraceMessage> => {
  try {
    const events = await readTraceEvents(file);
    return events ? { type: 'report', report: await analyzeTrace(events) } : { type: 'too-large' };
  } catch (error) {
    return { type: 'failed', message: error instanceof Error ? error.message : String(error) };
  }
};

addEventListener('message', async ({ data }: MessageEvent<Blob>) => {
  postMessage(await analyze(data));
});
