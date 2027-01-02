import { once } from 'node:events';
import { createServer } from 'node:http';
import { Effect } from 'effect';
import type { Browser, Page } from 'puppeteer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BrowserSettings, RunnerContext } from '@app-speed/audit/core/runner';

// Another host name gives the embedded page its own process, as on sites that embed an editor or a payment form.
const server = createServer((request, response) => {
  response.setHeader('Content-Type', 'text/html');
  response.end(
    request.url === '/embedded'
      ? '<h1>Embedded</h1>'
      : `<h1>Page</h1><iframe src="http://localhost:${port()}/embedded"></iframe>`,
  );
});
const port = () => {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture address');
  return address.port;
};

beforeAll(async () => {
  server.listen(0);
  await once(server, 'listening');
});
afterAll(() => new Promise((resolve) => server.close(resolve)));

/** Opens the page, does something to it and returns how the audit ends within two seconds, if it does. */
const open = (act: (browser: Browser, page: Page) => Promise<unknown>) =>
  Effect.gen(function* () {
    const { browser, page, crashed } = yield* RunnerContext({
      defaultViewport: { width: 800, height: 600 },
      userAgent: 'test',
    });
    yield* Effect.promise(() => page.goto(`http://127.0.0.1:${port()}/`, { waitUntil: 'load' }));
    yield* Effect.promise(() => act(browser, page));
    return yield* crashed.pipe(Effect.flip, Effect.timeoutOption('2 seconds'));
  }).pipe(
    Effect.scoped,
    Effect.provideService(BrowserSettings, { headless: true, sandbox: !process.env['CI'] }),
    Effect.runPromise,
  );

const crash = async (browser: Browser, url: string) => {
  const target = await browser.waitForTarget((candidate) => candidate.url().endsWith(url));
  const session = await target.createCDPSession();
  // The page is gone before it can answer.
  session.send('Page.crash').catch(() => undefined);
};

const pageCrashed = { _tag: 'Some', value: { _tag: 'PageCrashedError', message: expect.stringContaining('memory') } };

describe('a crash during an audit', () => {
  it('is noticed for the page itself', async () => {
    expect(await open((browser) => crash(browser, `127.0.0.1:${port()}/`))).toMatchObject(pageCrashed);
  });

  it('is noticed for an embedded page, which leaves the rest of the page intact', async () => {
    expect(await open((browser) => crash(browser, '/embedded'))).toMatchObject(pageCrashed);
  });

  it('is noticed when Chrome itself is killed', async () => {
    expect(await open(async (browser) => browser.process()?.kill('SIGKILL'))).toMatchObject(pageCrashed);
  });

  it('is not reported when the page navigates', async () => {
    expect(await open((_, page) => page.goto(`http://localhost:${port()}/embedded`))).toMatchObject({ _tag: 'None' });
  });
});
