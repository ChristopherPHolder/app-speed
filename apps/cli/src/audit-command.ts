import { Cause, Console, Effect, Option, Schema } from 'effect';
import { Argument, Command, Flag } from 'effect/cli';
import { BrowserSettings, toErrorPayload } from '@app-speed/audit/core/runner';
import {
  summarizeFlowResult,
  USER_FLOW_AUDIT_KIND,
  UserFlowFailureSchema,
  type UserFlowAuditDefinition,
} from '@app-speed/audit/user-flow/domain';
import { executeUserFlowAudit } from '@app-speed/audit/user-flow/runner';

import packageJson from '../package.json' with { type: 'json' };
import { readAuditFile } from './audit-file';
import {
  defaultOutputDirectory,
  formatSummary,
  prepareOutputDirectory,
  saveResult,
  type SavedFiles,
} from './audit-output';
import { AuditFailed } from './errors';

type Failure = typeof UserFlowFailureSchema.Type;

const describeFailure = ({ message, diagnostics }: Failure) => {
  // Puppeteer's own hint assumes its CLI is installed in the project.
  if (message.includes('Could not find Chrome'))
    return `Chrome is not installed. Install it with:\n\n  npx puppeteer@${packageJson.dependencies.puppeteer} browsers install chrome`;
  if (message.includes('No usable sandbox') || message.includes('without --no-sandbox'))
    return 'Chrome could not start its sandbox. In a container, try again with --no-sandbox.';
  const step = diagnostics?.steps[diagnostics.stepIndex];
  return step ? `Step ${step.stepOrdinal} (${step.stepType}) failed. ${message}` : message;
};

const printFiles = Effect.fn('printFiles')(function* ({ report, result }: SavedFiles) {
  yield* Console.log(`\n${report === null ? '' : `Report  ${report}\n`}Result  ${result}`);
});

const reportFailure = Effect.fn('reportFailure')(function* (failure: Failure, directory: string, json: boolean) {
  const message = describeFailure(failure);
  const partial = failure.partialResult;
  const summary =
    partial === undefined ? undefined : yield* summarizeFlowResult(partial).pipe(Effect.orElseSucceed(() => undefined));
  // The first step can fail before Lighthouse has measured anything.
  const completed = summary !== undefined && summary.steps.length > 0 ? summary : undefined;
  const files = completed ? yield* saveResult(directory, { flowResult: partial, reportHtml: null }) : undefined;

  if (json) {
    const { diagnostics } = failure;
    yield* Console.log(
      JSON.stringify(
        { status: 'FAILURE', error: { message, diagnostics }, steps: completed?.steps ?? [], files },
        null,
        2,
      ),
    );
  } else if (completed && files) {
    yield* Console.log(formatSummary(completed));
    yield* printFiles(files);
  }
  return yield* new AuditFailed({ message });
});

const runAudit = Effect.fn('runAudit')(function* (
  audit: UserFlowAuditDefinition,
  { directory, json }: { readonly directory: string; readonly json: boolean },
) {
  yield* prepareOutputDirectory(directory);
  // Progress goes to stderr, so stdout only has the result.
  yield* Console.error(`Running "${audit.title}" on ${audit.device}…\n`);

  const { flowResult, reportHtml } = yield* executeUserFlowAudit({
    auditId: 'local',
    kind: USER_FLOW_AUDIT_KIND,
    definition: audit,
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.interrupt
        : Schema.decodeUnknownEffect(UserFlowFailureSchema)(toErrorPayload(cause)).pipe(
            Effect.orDie,
            Effect.flatMap((failure) => reportFailure(failure, directory, json)),
          ),
    ),
  );

  const files = yield* saveResult(directory, { flowResult, reportHtml });
  const summary = yield* summarizeFlowResult(flowResult).pipe(Effect.orDie);
  if (json) return yield* Console.log(JSON.stringify({ status: 'SUCCESS', steps: summary.steps, files }, null, 2));
  yield* Console.log(formatSummary(summary));
  yield* printFiles(files);
});

export const auditCommand = Command.make(
  'audit',
  {
    file: Argument.File('file').pipe(Argument.withDescription('JSON file that describes the audit')),
    output: Flag.Directory('output').pipe(
      Flag.withAlias('o'),
      Flag.withDescription('Folder for the report and result (default: app-speed-results/<title>)'),
      Flag.optional,
    ),
    json: Flag.Boolean('json').pipe(
      Flag.withDescription('Print the summary as JSON'),
      Flag.withDefault(false),
      Flag.withoutNegation,
    ),
    headed: Flag.Boolean('headed').pipe(
      Flag.withDescription('Show the browser while the audit runs'),
      Flag.withDefault(false),
      Flag.withoutNegation,
    ),
    sandbox: Flag.Boolean('sandbox').pipe(
      Flag.withDescription("Use Chrome's sandbox. Containers may need --no-sandbox"),
      Flag.withDefault(true),
    ),
  },
  Effect.fn('auditCommand')(function* ({ file, output, json, headed, sandbox }) {
    const audit = yield* readAuditFile(file);
    const directory = Option.getOrElse(output, () => defaultOutputDirectory(audit));
    yield* runAudit(audit, { directory, json }).pipe(
      Effect.provideService(BrowserSettings, { headless: !headed, sandbox }),
    );
  }),
).pipe(
  Command.withDescription('Run a user-flow audit on this machine and save its Lighthouse report'),
  Command.withExamples([
    { command: 'app-speed audit checkout.json', description: 'Run an audit' },
    { command: 'app-speed audit checkout.json --headed', description: 'Watch the browser to debug a step' },
    { command: 'app-speed audit checkout.json --json', description: 'Print the summary for a script' },
  ]),
);
