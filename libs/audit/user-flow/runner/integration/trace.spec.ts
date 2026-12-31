import { once } from 'node:events';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { gunzipSync } from 'node:zlib';
import { NodeServices } from '@effect/platform-node';
import { Effect, Layer, Result } from 'effect';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Throttling } from '@app-speed/audit/core/domain';
import { BrowserSettings } from '@app-speed/audit/core/runner';
import type { UserFlowAuditDefinition } from '@app-speed/audit/user-flow/domain';

import { UserFlowDriver } from '../src/index';

type TraceEvent = {
  readonly name: string;
  readonly cat: string;
  readonly ts: number;
  readonly args: { readonly data?: { readonly url?: string; readonly requestId?: string } };
};
type Steps = UserFlowAuditDefinition['steps'];

const SCRIPT_BYTES = 60_000;
const server = createServer((request, response) => {
  if (request.url === '/data.js') {
    response.setHeader('Content-Type', 'text/javascript');
    response.end(`/*${'x'.repeat(SCRIPT_BYTES)}*/`);
    return;
  }
  response.setHeader('Content-Type', 'text/html');
  response.end('<!doctype html><title>Trace fixture</title><h1>Trace fixture</h1><script src="/data.js"></script>');
});
let baseUrl: string;

beforeAll(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

const runtime = Layer.merge(
  UserFlowDriver.layer.pipe(Layer.provide(NodeServices.layer)),
  Layer.succeed(BrowserSettings)({ headless: true, sandbox: !process.env['CI'] }),
);

const startTrace = (name?: string) => ({ type: 'customStep', step: 'startTrace', name }) as const;
const stopTrace = { type: 'customStep', step: 'stopTrace' } as const;
const navigate = (path = '/') => ({ type: 'navigate', url: `${baseUrl}${path}` }) as const;

const readTrace = async (path: string) => ({
  bytes: (await stat(path)).size,
  events: JSON.parse(gunzipSync(await readFile(path)).toString('utf8')).traceEvents as ReadonlyArray<TraceEvent>,
});

/** Runs steps in Chrome. The driver is used directly, because audit definitions only allow HTTPS pages. */
const run = (steps: Steps, throttling?: Throttling) =>
  Effect.gen(function* () {
    const { start } = yield* UserFlowDriver;
    const session = yield* start({ title: 'Trace', device: 'mobile', steps, throttling });
    const recording = steps.map((step) =>
      step.type === 'customStep' && 'step' in step
        ? {
            type: step.type,
            name: step.step,
            parameters: 'name' in step && step.name ? { name: step.name } : undefined,
          }
        : step,
    );
    const replay = yield* session
      .replay({ title: 'Trace', device: 'mobile', steps: recording } as never, 30_000)
      .pipe(Effect.result);
    const results = yield* session.results;
    // The files are deleted with the scope.
    const traces = yield* Effect.promise(() =>
      Promise.all(
        results.flatMap((result) =>
          result.type === 'trace' ? [readTrace(result.file).then((content) => ({ result, ...content }))] : [],
        ),
      ),
    );
    yield* session.dispose;
    return { replay, results, traces };
  }).pipe(Effect.scoped, Effect.provide(runtime), Effect.runPromise);

/** How long Chrome took to receive the script, in milliseconds. */
const scriptDuration = (events: ReadonlyArray<TraceEvent>) => {
  const request = events.find(
    ({ name, args }) => name === 'ResourceSendRequest' && args.data?.url?.endsWith('/data.js'),
  );
  const finish = events.find(
    ({ name, args }) => name === 'ResourceFinish' && args.data?.requestId === request?.args.data?.requestId,
  );
  if (!request || !finish) throw new Error('The trace has no finished request for the script');
  return (finish.ts - request.ts) / 1000;
};

describe('traces recorded by Chrome', () => {
  it('records one file per trace, next to a Lighthouse result', async () => {
    const { replay, results, traces } = await run([
      startTrace('Home'),
      navigate(),
      stopTrace,
      { type: 'customStep', step: 'snapshot' },
      startTrace(),
      navigate('/second'),
      stopTrace,
    ]);
    expect(Result.isSuccess(replay)).toBe(true);
    expect(results.map(({ type }) => type)).toEqual(['trace', 'trace', 'lighthouse']);
    expect(traces.map(({ result }) => result.name)).toEqual(['Home', 'Trace 2']);

    const [{ result, bytes, events }] = traces;
    expect(result).not.toHaveProperty('incomplete');
    expect(result.sizeBytes).toBe(bytes);
    expect(events.some(({ cat }) => cat.includes('v8.cpu_profiler'))).toBe(true);
    expect(events.some(({ name }) => name === 'Screenshot')).toBe(true);
    expect(scriptDuration(events)).toBeLessThan(400);
  });

  it('throttles the network, also after a Lighthouse step', async () => {
    // 60 kB at 480 kbps takes about a second.
    const throttling = { latencyMs: 100, downloadKbps: 480, uploadKbps: 480, cpuSlowdown: 2 };
    const { replay, results, traces } = await run(
      [
        startTrace(),
        navigate(),
        stopTrace,
        { type: 'customStep', step: 'startNavigation' },
        navigate('/lighthouse'),
        { type: 'customStep', step: 'endNavigation' },
        { type: 'customStep', step: 'clearCache' },
        startTrace(),
        navigate('/after'),
        stopTrace,
      ],
      throttling,
    );
    expect(Result.isSuccess(replay)).toBe(true);
    expect(traces).toHaveLength(2);
    for (const { result, events } of traces) {
      expect(result.throttling).toEqual(throttling);
      expect(scriptDuration(events)).toBeGreaterThan(800);
    }
    expect(results[2]).toMatchObject({
      flowResult: { steps: [{ lhr: { configSettings: { throttlingMethod: 'devtools' } } }] },
    });
  });

  it('keeps the interrupted trace of a journey that fails', async () => {
    const { replay, results, traces } = await run([
      startTrace('Checkout'),
      navigate(),
      { type: 'click', selectors: [['#missing']], offsetX: 1, offsetY: 1, timeout: 200 },
      stopTrace,
    ]);
    expect(Result.isFailure(replay) && replay.failure).toMatchObject({
      message: 'Replay step timed out after 200ms.',
      diagnostics: { stepIndex: 2, steps: [{ stepName: 'Checkout' }, {}, {}, {}] },
    });
    expect(results).toMatchObject([{ type: 'trace', name: 'Checkout', incomplete: true }]);
    expect(scriptDuration(traces[0].events)).toBeGreaterThan(0);
  });
});
