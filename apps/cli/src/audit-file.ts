import { Effect, FileSystem, Schema, SchemaIssue } from 'effect';
import { UserFlowAuditDefinitionSchema } from '@app-speed/audit/user-flow/domain';

import { InvalidAuditFile } from './errors';

const parseJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeAudit = Schema.decodeUnknownEffect(UserFlowAuditDefinitionSchema, { errors: 'all' });
const toIssues = SchemaIssue.makeFormatterStandardSchemaV1();

const formatPath = (path: ReadonlyArray<PropertyKey>) =>
  path.reduce<string>((parent, key) => {
    if (typeof key === 'number') return `${parent}[${key}]`;
    return parent === '' ? String(key) : `${parent}.${String(key)}`;
  }, '');

/** One line per invalid field, such as `steps[1].url: Missing key`. */
export const formatAuditIssue = (issue: SchemaIssue.Issue) => {
  const messages = new Map<string, string[]>();
  for (const { message, path } of toIssues(issue).issues) {
    const field = formatPath((path ?? []).map((segment) => (typeof segment === 'object' ? segment.key : segment)));
    // An unknown step type is reported as the shape of every step. The type names are enough.
    const text = message.replace(/\{ readonly "type": ("[^"]+"), \.\.\. \}/g, '$1');
    messages.set(field, [...(messages.get(field) ?? []), text]);
  }
  return [...messages]
    .map(([field, texts]) => {
      // A value that matches no variant of a step is reported once per variant.
      const [first = '', ...rest] = [...new Set(texts)];
      const message = [first, ...rest.map((text) => text.replace(/^Expected /, ''))].join(' | ');
      return field === '' ? message : `${field}: ${message}`;
    })
    .join('\n');
};

/** Reads and validates an audit before a browser starts. */
export const readAuditFile = Effect.fn('readAuditFile')(function* (file: string) {
  const invalid = (reason: string) => new InvalidAuditFile({ file, reason });
  const fs = yield* FileSystem.FileSystem;
  const content = yield* fs
    .readFileString(file)
    .pipe(
      Effect.mapError((error) =>
        invalid(error.reason._tag === 'NotFound' ? 'The file does not exist.' : 'The file could not be read.'),
      ),
    );
  const json = yield* parseJson(content).pipe(Effect.mapError(() => invalid('The file does not contain valid JSON.')));
  return yield* decodeAudit(json).pipe(Effect.mapError((error) => invalid(formatAuditIssue(error.issue))));
});
