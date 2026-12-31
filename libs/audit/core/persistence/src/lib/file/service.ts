import { Context, Effect, Option, Schema, type Stream } from 'effect';

export class AuditFileStoreError extends Schema.TaggedError<AuditFileStoreError>()('AuditFileStoreError', {
  operation: Schema.Literals(['put', 'get']),
  cause: Schema.optional(Schema.Defect()),
}) {}

type AuditFileKey = {
  /** Scopes the file, so a reference from one audit cannot open a file of another. */
  readonly auditId: string;
  readonly file: string;
};

/** Stores files that are too large to hold in memory, such as traces. Records hold everything else. */
export class AuditFileStore extends Context.Service<
  AuditFileStore,
  {
    readonly put: <E>(
      key: AuditFileKey,
      content: Stream.Stream<Uint8Array, E>,
      sizeBytes: number,
    ) => Effect.Effect<void, AuditFileStoreError>;
    readonly get: (
      key: AuditFileKey,
    ) => Effect.Effect<
      Option.Option<{ readonly sizeBytes: number; readonly content: Stream.Stream<Uint8Array, AuditFileStoreError> }>,
      AuditFileStoreError
    >;
  }
>()('audit/core/AuditFileStore') {}
