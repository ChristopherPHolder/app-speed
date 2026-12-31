import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { NodeServices } from '@effect/platform-node';
import { BrowserSettings } from '@app-speed/audit/core/runner';
import { UserFlowDriver } from '@app-speed/audit/user-flow/runner';
import { Cause, Effect, Exit, Layer, Runtime } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cli } from './cli';

const audit = {
  title: 'Checkout flow',
  device: 'mobile',
  steps: [
    { type: 'customStep', step: 'startNavigation', name: 'Home page' },
    { type: 'navigate', url: 'https://example.com' },
    { type: 'customStep', step: 'endNavigation' },
  ],
};
const flowResult = {
  name: 'Checkout flow',
  steps: [
    {
      name: 'Home page',
      lhr: {
        gatherMode: 'navigation',
        categories: { performance: { score: 0.42 }, accessibility: { score: null } },
        audits: {
          'largest-contentful-paint': { title: 'Largest Contentful Paint', displayValue: '4.2 s', score: 0.3 },
        },
      },
    },
  ],
};
const replayFailure = Object.assign(new Error('Target element was not found.'), {
  diagnostics: {
    stepIndex: 1,
    stepOrdinal: 2,
    lastSuccessfulStepIndex: 0,
    steps: [
      { stepIndex: 0, stepOrdinal: 1, stepType: 'customStep', timeoutMs: 1, status: 'completed' },
      { stepIndex: 1, stepOrdinal: 2, stepType: 'click', timeoutMs: 1, status: 'failed' },
    ],
    evidence: 'Log',
  },
});

let directory: string;
let stdout: string[];
let stderr: string[];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'app-speed-cli-'));
  stdout = [];
  stderr = [];
  vi.spyOn(console, 'log').mockImplementation((...args) => void stdout.push(args.join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...args) => void stderr.push(args.join(' ')));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

type Scenario = { replay?: unknown; start?: unknown; result?: unknown; traces?: ReadonlyArray<string> };

/** Runs the CLI against a fake browser and returns its exit code. */
const run = async (args: ReadonlyArray<string>, scenario: Scenario = {}) => {
  const started: (typeof BrowserSettings.Service)[] = [];
  const driver = Layer.succeed(UserFlowDriver)({
    start: () =>
      Effect.gen(function* () {
        started.push(yield* BrowserSettings);
        if (scenario.start) return yield* Effect.fail(scenario.start);
        return {
          replay: () => (scenario.replay ? Effect.fail(scenario.replay) : Effect.void),
          results: Effect.succeed([
            ...(scenario.result === null
              ? []
              : [
                  {
                    type: 'lighthouse' as const,
                    flowResult: scenario.result ?? flowResult,
                    reportHtml: '<html></html>',
                  },
                ]),
            ...(scenario.traces ?? []).map((file) => ({
              type: 'trace' as const,
              name: 'Checkout',
              file,
              sizeBytes: 2_340_000,
              durationMs: 12_345,
            })),
          ]),
          dispose: Effect.void,
        };
      }),
  });
  const exit = await Effect.runPromiseExit(cli(args).pipe(Effect.provide(Layer.merge(NodeServices.layer, driver))));
  const code = Exit.isSuccess(exit) ? 0 : Runtime.getErrorExitCode(Cause.squash(exit.cause));
  // Nx forces colours on.
  const text = (lines: ReadonlyArray<string>) => stripVTControlCharacters(lines.join('\n'));
  return { code, started, stdout: text(stdout), stderr: text(stderr) };
};

const writeAudit = async (content: unknown) => {
  const file = join(directory, 'audit.json');
  await writeFile(file, typeof content === 'string' ? content : JSON.stringify(content));
  return file;
};
const exists = (file: string) =>
  stat(file).then(
    () => true,
    () => false,
  );

describe('app-speed audit', () => {
  it('prints the summary and saves the report and result', async () => {
    const output = join(directory, 'results');
    const { code, stdout } = await run(['audit', await writeAudit(audit), '--output', output]);

    expect(code).toBe(0);
    expect(stdout).toContain('Home page\n  Performance 42\n  LCP 4.2 s');
    expect(stdout).not.toContain('Accessibility');
    expect(stdout).toContain(join(output, 'report.html'));
    expect(await readFile(join(output, 'report.html'), 'utf8')).toBe('<html></html>');
    expect(JSON.parse(await readFile(join(output, 'result.json'), 'utf8'))).toEqual(flowResult);
  });

  it('prints only JSON on stdout with --json', async () => {
    const { code, stdout } = await run(['audit', await writeAudit(audit), '-o', directory, '--json']);

    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({
      status: 'SUCCESS',
      steps: [{ name: 'Home page', scores: { performance: 42 } }],
      files: { report: join(directory, 'report.html'), result: join(directory, 'result.json') },
    });
  });

  it('hides the browser and keeps the sandbox unless told otherwise', async () => {
    const file = await writeAudit(audit);

    expect((await run(['audit', file, '-o', directory])).started).toEqual([{ headless: true, sandbox: true }]);
    expect((await run(['audit', file, '-o', directory, '--headed', '--no-sandbox'])).started).toEqual([
      { headless: false, sandbox: false },
    ]);
  });

  it('names the failed step, keeps completed results and drops the previous report', async () => {
    const file = await writeAudit(audit);
    await run(['audit', file, '-o', directory]);
    const { code, stdout, stderr } = await run(['audit', file, '-o', directory], { replay: replayFailure });

    expect(code).toBe(2);
    expect(stdout).toContain('Performance 42');
    expect(stderr).toContain('Step 2 (click) failed. Target element was not found.');
    expect(await exists(join(directory, 'result.json'))).toBe(true);
    expect(await exists(join(directory, 'report.html'))).toBe(false);
  });

  it('reports failures as JSON with --json', async () => {
    const { code, stdout } = await run(['audit', await writeAudit(audit), '-o', directory, '--json'], {
      replay: replayFailure,
      result: { name: 'Checkout flow', steps: [] },
    });

    expect(code).toBe(2);
    expect(JSON.parse(stdout)).toMatchObject({
      status: 'FAILURE',
      error: { message: 'Step 2 (click) failed. Target element was not found.', diagnostics: { stepOrdinal: 2 } },
      steps: [],
    });
  });

  it('saves traces and replaces those of an earlier run', async () => {
    const recorded = join(directory, 'recorded.json.gz');
    await writeFile(recorded, 'trace');
    const output = join(directory, 'results');
    const file = await writeAudit(audit);
    await run(['audit', file, '-o', output], { traces: [recorded, recorded] });
    const { code, stdout } = await run(['audit', file, '-o', output], { traces: [recorded], result: null });

    expect(code).toBe(0);
    expect(stdout).toMatch(/\nCheckout\n {2}Trace of 12\.3 s · 2\.3 MB\n\nTrace {3}\S+trace-1\.json\.gz$/);
    expect(await readdir(output)).toEqual(['trace-1.json.gz']);
    expect(await readFile(join(output, 'trace-1.json.gz'), 'utf8')).toBe('trace');
  });

  it('keeps the trace of a failed journey', async () => {
    const recorded = join(directory, 'recorded.json.gz');
    await writeFile(recorded, 'trace');
    const { code, stdout } = await run(['audit', await writeAudit(audit), '-o', directory, '--json'], {
      replay: replayFailure,
      result: null,
      traces: [recorded],
    });

    expect(code).toBe(2);
    expect(JSON.parse(stdout)).toMatchObject({
      status: 'FAILURE',
      traces: [{ name: 'Checkout', durationMs: 12_345 }],
      files: { report: null, result: null, traces: [join(directory, 'trace-1.json.gz')] },
    });
  });

  it('explains how to install Chrome when it is missing', async () => {
    const { code, stderr } = await run(['audit', await writeAudit(audit), '-o', directory], {
      start: new Error('Could not find Chrome (ver. 1).'),
    });

    expect(code).toBe(2);
    expect(stderr).toMatch(/npx puppeteer@\d+\.\d+\.\d+ browsers install chrome/);
  });

  it.each([
    ['a missing file', undefined, 'The file does not exist.'],
    ['malformed JSON', '{', 'The file does not contain valid JSON.'],
    ['every invalid field', { ...audit, title: undefined, device: 'tablet' }, /title: .*\ndevice: Expected "mobile"/],
    [
      'an unknown step type',
      { ...audit, steps: [audit.steps[0], { type: 'clik' }] },
      /steps\[1\]: Expected "change" \| "click"/,
    ],
  ])('rejects %s before starting a browser', async (_, content, message) => {
    const file = content === undefined ? join(directory, 'missing.json') : await writeAudit(content);
    const { code, started, stdout, stderr } = await run(['audit', file]);

    expect(code).toBe(1);
    expect(started).toEqual([]);
    expect(stdout).toBe('');
    expect(stderr).toMatch(message);
  });

  it('rejects an output folder it cannot create before starting a browser', async () => {
    const file = await writeAudit(audit);
    const readOnly = join(directory, 'read-only');
    await mkdir(readOnly, { mode: 0o500 });
    const { code, started, stderr } = await run(['audit', file, '--output', join(readOnly, 'results')]);

    expect(code).toBe(1);
    expect(started).toEqual([]);
    expect(stderr).toContain('Results cannot be saved');
  });
});
