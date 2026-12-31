import { randomUUID } from 'node:crypto';
import { Context, Effect, FileSystem, Layer, Schedule, Schema } from 'effect';
import { HttpClient, HttpClientRequest } from 'effect/http';

import { MAX_AUDIT_FILE_BYTES } from '@app-speed/audit/core/domain';

import { getApiBaseUrl, getHttpClient } from '../queue/control-plane.effect';

export class AuditFileError extends Schema.TaggedError<AuditFileError>()('AuditFileError', {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

type AuditFile = {
  readonly auditId: string;
  /** A readable file name, for stores that people browse. */
  readonly name: string;
  readonly path: string;
};

/** Keeps files that are too large for an audit result, such as traces. */
export class AuditFiles extends Context.Service<
  AuditFiles,
  {
    /** Returns the reference by which the audit result names the file. */
    readonly store: (file: AuditFile) => Effect.Effect<string, AuditFileError>;
  }
>()('audit/core/AuditFiles') {
  /** Uploads to the App Speed API, which keeps the files private to those who can see the audit. */
  static readonly hosted = Layer.effect(AuditFiles)(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const client = yield* HttpClient.HttpClient;

      return {
        store: Effect.fn('runner.files.store')(
          function* ({ auditId, path }) {
            const { size } = yield* fs.stat(path);
            yield* Effect.annotateCurrentSpan({ 'audit.id': auditId, 'audit.file_bytes': Number(size) });
            if (Number(size) > MAX_AUDIT_FILE_BYTES)
              return yield* new AuditFileError({
                message: `A trace is larger than ${MAX_AUDIT_FILE_BYTES / 1024 / 1024} MB. Stop it earlier or record a shorter part of the journey.`,
              });

            const file = randomUUID();
            const url = new URL(`runner/files/${auditId}/${file}`, yield* getApiBaseUrl).toString();
            const api = yield* getHttpClient;
            yield* HttpClientRequest.put(url).pipe(
              HttpClientRequest.bodyFile(path, { contentType: 'application/gzip' }),
              Effect.flatMap(api.execute),
              // The same file id is reused, so a retry replaces what a lost response may have stored.
              Effect.retry({ times: 4, schedule: Schedule.exponential('1 second') }),
            );
            return file;
          },
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(HttpClient.HttpClient, client),
          Effect.mapError((error) =>
            error._tag === 'AuditFileError'
              ? error
              : new AuditFileError({ message: 'A trace was recorded, but it could not be stored.', cause: error }),
          ),
        ),
      };
    }),
  );
}
