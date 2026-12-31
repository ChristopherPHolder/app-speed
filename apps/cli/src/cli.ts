import { Command } from 'effect/cli';

import packageJson from '../package.json' with { type: 'json' };
import { auditCommand } from './audit-command';

const command = Command.make('app-speed').pipe(
  Command.withDescription(packageJson.description),
  Command.withSubcommands([auditCommand]),
);

export const cli = Command.runWith(command, { version: packageJson.version });
