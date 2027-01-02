import { Config, Context, Data, Deferred, Effect, Option } from 'effect';
import { Browser, launch, type Viewport } from 'puppeteer';

/**
 * How the browser is launched. The defaults suit the hosted runner, whose container cannot use Chrome's sandbox.
 * Without `headless`, `RUNNER_HEADLESS` decides.
 */
export const BrowserSettings = Context.Reference<{ readonly headless?: boolean; readonly sandbox: boolean }>(
  'audit/core/BrowserSettings',
  { defaultValue: () => ({ sandbox: false }) },
);

export class BrowserLaunchError extends Data.TaggedError('BrowserLaunchError')<{
  readonly message: string;
  readonly cause: unknown;
}> {}

class PageCrashedError extends Data.TaggedError('PageCrashedError')<{ readonly message: string }> {}

/**
 * Fails once Chrome loses a page, an embedded page or itself, and otherwise never ends. Linux kills these processes
 * when memory runs out. Without this, a journey goes on without the page and is measured as if nothing happened.
 */
const watchForCrash = Effect.fn('runner.audit.watchForCrash')(function* (browser: Browser) {
  const crashed = yield* Deferred.make<never, PageCrashedError>();
  const crash = () => {
    const message =
      'A page crashed during the audit. It probably needs more memory than the machine that runs the audit has.';
    Deferred.doneUnsafe(crashed, Effect.fail(new PageCrashedError({ message })));
  };
  yield* Effect.promise(async () => {
    const session = await browser.target().createCDPSession();
    session.on('Target.targetCrashed', crash);
    await session.send('Target.setDiscoverTargets', { discover: true });
  });
  browser.once('disconnected', crash);
  return Deferred.await(crashed);
});

/** An unresponsive Chrome must not block the queue or keep using memory, so it is killed if it does not close. */
const closeBrowser = (browser: Browser) =>
  Effect.tryPromise(() => browser.close()).pipe(
    Effect.timeout('10 seconds'),
    Effect.catch((error) =>
      Effect.logWarning(`Chrome did not close and will be killed: ${String(error)}`).pipe(
        Effect.andThen(Effect.sync(() => browser.process()?.kill('SIGKILL'))),
      ),
    ),
    Effect.asVoid,
  );

export const RunnerContext = Effect.fn('runner.audit.acquireContext')(function* ({
  defaultViewport,
  userAgent,
}: {
  defaultViewport: Viewport;
  userAgent: string;
}) {
  const settings = yield* BrowserSettings;
  const headless = settings.headless ?? (yield* Config.Boolean('RUNNER_HEADLESS').pipe(Config.withDefault(false)));
  const testCertificateSpki = yield* Config.String('TEST_HTTPS_CERT_SPKI').pipe(Config.option);
  const args = [
    ...(settings.sandbox ? [] : ['--no-sandbox', '--disable-setuid-sandbox']),
    ...Option.match(testCertificateSpki, {
      onNone: () => [],
      onSome: (spki) => [`--ignore-certificate-errors-spki-list=${spki}`],
    }),
  ];
  const browser = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () => launch({ headless, args, defaultViewport }),
      catch: (cause) =>
        new BrowserLaunchError({ message: cause instanceof Error ? cause.message : 'Chrome did not start.', cause }),
    }),
    closeBrowser,
  );

  const page = yield* Effect.promise(() => browser.pages()).pipe(
    Effect.map((pages) => Option.fromNullishOr(pages.at(0))),
    Effect.flatMap(
      Option.match({
        onSome: (page) => Effect.succeed(page),
        onNone: () => Effect.promise(() => browser.newPage()),
      }),
    ),
  );

  yield* Effect.promise(() => page.setUserAgent({ userAgent }));
  return { browser, page, crashed: yield* watchForCrash(browser) };
});
