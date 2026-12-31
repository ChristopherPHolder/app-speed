import { Readable } from 'node:stream';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { Effect, Layer, Option, Stream } from 'effect';

import { isMissingObject, makeRecordBucket } from '../record/s3-bucket';
import { AuditFileStore, AuditFileStoreError } from './service';

export const AwsS3AuditFileStoreLive = Layer.effect(AuditFileStore)(
  Effect.gen(function* () {
    const { bucket, client } = yield* makeRecordBucket({
      // The SDK adds its default checksum by reading the whole stream into memory, however fast S3 accepts it.
      requestChecksumCalculation: 'WHEN_REQUIRED',
    });
    const failed = (operation: 'put' | 'get') => (cause: unknown) => new AuditFileStoreError({ operation, cause });
    const keyOf = ({ auditId, file }: { auditId: string; file: string }) => `audit-file:${auditId}:${file}`;

    return {
      put: Effect.fn('AuditFileStore.s3.put')(function* (key, content, sizeBytes) {
        const body = Readable.fromWeb(Stream.toReadableStream(content) as Parameters<typeof Readable.fromWeb>[0]);
        yield* Effect.tryPromise({
          try: (abortSignal) =>
            client.send(
              new PutObjectCommand({
                Bucket: bucket,
                Key: keyOf(key),
                Body: body,
                // S3 needs the size up front to accept a stream.
                ContentLength: sizeBytes,
                ContentType: 'application/gzip',
              }),
              { abortSignal },
            ),
          catch: failed('put'),
        }).pipe(Effect.ensuring(Effect.sync(() => body.destroy())));
      }),
      get: Effect.fn('AuditFileStore.s3.get')(function* (key) {
        const response = yield* Effect.tryPromise({
          try: () =>
            client.send(new GetObjectCommand({ Bucket: bucket, Key: keyOf(key) })).catch((error: unknown) => {
              if (isMissingObject(error)) return null;
              throw error;
            }),
          catch: failed('get'),
        });
        if (!response?.Body) return Option.none();
        const body = response.Body.transformToWebStream() as ReadableStream<Uint8Array>;
        return Option.some({
          sizeBytes: response.ContentLength ?? 0,
          content: Stream.fromReadableStream({ evaluate: () => body, onError: failed('get') }),
        });
      }),
    };
  }),
);
