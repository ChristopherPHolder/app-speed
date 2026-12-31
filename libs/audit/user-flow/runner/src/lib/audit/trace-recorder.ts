import { open } from 'node:fs/promises';
import { join } from 'node:path';
import type { CDPSession, Page, Protocol } from 'puppeteer';

import type { Throttling } from '@app-speed/audit/core/domain';
import type { TraceResult } from '@app-speed/audit/user-flow/domain';

/** What the DevTools Performance panel records, so a downloaded trace opens there in full. */
const TRACE_CATEGORIES = [
  'devtools.timeline',
  'v8.execute',
  'disabled-by-default-devtools.timeline',
  'disabled-by-default-devtools.timeline.frame',
  'toplevel',
  'blink.console',
  'blink.user_timing',
  'latencyInfo',
  'loading',
  'disabled-by-default-devtools.timeline.stack',
  'disabled-by-default-v8.cpu_profiler',
  'disabled-by-default-devtools.screenshot',
];

type ActiveTrace = { readonly client: CDPSession; readonly name: string; readonly startedAt: number };

/**
 * Records Chrome performance traces into gzipped files. Chrome compresses a trace and it goes to disk in chunks,
 * because an uncompressed trace can be larger than the runner's memory allows.
 */
export class TraceRecorder {
  /** `file` is the path of the recording on this machine. */
  readonly traces: TraceResult[] = [];
  private active?: ActiveTrace;

  constructor(
    private readonly page: Pick<Page, 'createCDPSession'>,
    private readonly directory: string,
    private readonly throttling?: Throttling,
  ) {}

  async start(name = `Trace ${this.traces.length + 1}`): Promise<void> {
    if (this.active) throw new Error('A trace is already being recorded');
    const client = await this.page.createCDPSession();
    await client.send('Tracing.start', {
      transferMode: 'ReturnAsStream',
      streamCompression: 'gzip',
      traceConfig: { excludedCategories: ['*'], includedCategories: TRACE_CATEGORIES },
    });
    this.active = { client, name, startedAt: performance.now() };
  }

  async stop({ interrupted = false } = {}): Promise<void> {
    if (!this.active) throw new Error('No trace is being recorded');
    const { client, name, startedAt } = this.active;
    this.active = undefined;
    const durationMs = Math.round(performance.now() - startedAt);

    const completed = new Promise<Protocol.Tracing.TracingCompleteEvent>((resolve, reject) => {
      client.once('Tracing.tracingComplete', resolve);
      client.once('CDPSession.Disconnected', () => reject(new Error('Chrome closed before the trace was saved')));
    });
    // `Tracing.end` may fail first, which leaves nobody to observe this rejection.
    completed.catch(() => undefined);
    await client.send('Tracing.end');
    const { stream, dataLossOccurred } = await completed;
    if (!stream) throw new Error('Chrome did not return the trace');

    const file = join(this.directory, `trace-${this.traces.length + 1}.json.gz`);
    const sizeBytes = await saveStream(client, stream, file);
    await client.detach();
    this.traces.push({
      type: 'trace',
      name,
      file,
      sizeBytes,
      durationMs,
      ...(dataLossOccurred || interrupted ? { incomplete: true } : {}),
      ...(this.throttling ? { throttling: this.throttling } : {}),
    });
  }

  /** Keeps what was recorded before a step failed, which shows why it failed. */
  async stopInterrupted(): Promise<void> {
    if (this.active) await this.stop({ interrupted: true });
  }
}

const saveStream = async (client: CDPSession, handle: string, path: string): Promise<number> => {
  const file = await open(path, 'w');
  let size = 0;
  try {
    for (let eof = false; !eof;) {
      const chunk = await client.send('IO.read', { handle });
      const { bytesWritten } = await file.write(Buffer.from(chunk.data, chunk.base64Encoded ? 'base64' : 'utf8'));
      size += bytesWritten;
      eof = chunk.eof;
    }
  } finally {
    await file.close();
    await client.send('IO.close', { handle });
  }
  return size;
};
