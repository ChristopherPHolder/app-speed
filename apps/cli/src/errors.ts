import { Runtime, Schema } from 'effect';
import { CliError } from 'effect/cli';

/** The audit file could not be read or is not a valid audit. Exits with 1, like Effect's own usage errors. */
export class InvalidAuditFile extends Schema.TaggedError<InvalidAuditFile, { readonly brand: unique symbol }>()(
  'InvalidAuditFile',
  {
    file: Schema.String,
    reason: Schema.String,
  },
) {
  override get [CliError.userMessage]() {
    return `${this.file} is not a valid audit.\n\n${this.reason}`;
  }
}

export class OutputNotWritable extends Schema.TaggedError<OutputNotWritable, { readonly brand: unique symbol }>()(
  'OutputNotWritable',
  {
    directory: Schema.String,
  },
) {
  override get [CliError.userMessage]() {
    return `Results cannot be saved in ${this.directory}. Choose another folder with --output.`;
  }
}

/** The audit started but did not complete. Exits with 2 so scripts can tell it apart from invalid input. */
export class AuditFailed extends Schema.TaggedError<AuditFailed, { readonly brand: unique symbol }>()('AuditFailed', {
  message: Schema.String,
}) {
  override readonly [Runtime.errorExitCode] = 2;
  override get [CliError.userMessage]() {
    return this.message;
  }
}
