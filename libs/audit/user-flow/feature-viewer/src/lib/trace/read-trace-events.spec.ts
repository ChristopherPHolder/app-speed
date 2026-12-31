// @vitest-environment node

import { gzipSync } from 'node:zlib';

import { readTraceEvents } from './read-trace-events';

const gzip = (text: string) => new Response(new Uint8Array(gzipSync(text))).blob();

it('reads the events of a gzipped trace', async () => {
  const events = [{ name: 'Größe' }, { name: 'RunTask' }];
  expect(await readTraceEvents(await gzip(JSON.stringify({ traceEvents: events })))).toEqual(events);
});

it('stops when the uncompressed trace is too large', async () => {
  const trace = await gzip(JSON.stringify({ traceEvents: ['x'.repeat(10_000)] }));
  expect(trace.size).toBeLessThan(1000);
  expect(await readTraceEvents(trace, 1000)).toBeUndefined();
});

it('rejects files that are not traces', async () => {
  await expect(readTraceEvents(await gzip('{"steps":[]}'))).rejects.toThrow('not a Chrome trace');
  await expect(readTraceEvents(new Blob(['no gzip']))).rejects.toThrow();
});
