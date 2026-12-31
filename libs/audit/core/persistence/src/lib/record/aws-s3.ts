import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { Effect, Layer, Schema } from 'effect';

import { isMissingObject, makeRecordBucket } from './s3-bucket';
import { RecordKeySchema, type RecordKey } from './schema';
import { RecordPersistenceError, RecordPersistenceService } from './service';

const makeRecordKey = (value: string): RecordKey => Schema.decodeUnknownSync(RecordKeySchema)(value);

export const AwsS3RecordPersistenceService = Layer.effect(RecordPersistenceService)(
  Effect.gen(function* () {
    const { bucket, client } = yield* makeRecordBucket();

    return {
      makeRecordKey,
      decodeRecordKey: (value: string) => Schema.decodeUnknownEffect(RecordKeySchema)(value),
      put: (key: RecordKey, value: string) =>
        Effect.tryPromise({
          try: () =>
            client.send(
              new PutObjectCommand({
                Bucket: bucket,
                Key: key,
                Body: value,
                ContentType: 'text/plain; charset=utf-8',
              }),
            ),
          catch: (cause) =>
            RecordPersistenceError.make({
              operation: 'put',
              key,
              message: 'Failed to put record.',
              cause,
            }),
        }).pipe(Effect.asVoid),
      get: (key: RecordKey) =>
        Effect.tryPromise({
          try: async () => {
            try {
              const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
              return (await response.Body?.transformToString()) ?? null;
            } catch (error) {
              if (isMissingObject(error)) return null;
              throw error;
            }
          },
          catch: (cause) =>
            RecordPersistenceError.make({
              operation: 'get',
              key,
              message: 'Failed to get record.',
              cause,
            }),
        }),
    };
  }),
);
