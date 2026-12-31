import { NoSuchKey, S3Client, type S3ClientConfig } from '@aws-sdk/client-s3';
import { Config, Effect, Option, Schema } from 'effect';

import { AwsRegionSchema, RecordKeySchema, RecordPersistenceBucketSchema } from './schema';
import { RecordPersistenceError } from './service';

const recordPersistenceBucketConfig = Config.String('RECORD_PERSISTENCE_BUCKET');
const awsRegionConfig = Config.String('AWS_REGION').pipe(Config.option);
const awsDefaultRegionConfig = Config.String('AWS_DEFAULT_REGION').pipe(Config.option);

const resolveAwsRegion = Effect.gen(function* () {
  const region = yield* awsRegionConfig;
  if (Option.isSome(region)) {
    return yield* Schema.decodeUnknownEffect(AwsRegionSchema)(region.value);
  }

  const defaultRegion = yield* awsDefaultRegionConfig;
  if (Option.isSome(defaultRegion)) {
    return yield* Schema.decodeUnknownEffect(AwsRegionSchema)(defaultRegion.value);
  }

  return yield* RecordPersistenceError.make({
    operation: 'get',
    key: Schema.decodeUnknownSync(RecordKeySchema)('record-persistence-config:aws-region'),
    message: 'AWS_REGION or AWS_DEFAULT_REGION is required for S3 record persistence.',
  });
});

/** The private bucket that records and audit files share. */
export const makeRecordBucket = Effect.fnUntraced(function* (options?: S3ClientConfig) {
  const bucket = yield* recordPersistenceBucketConfig.pipe(
    Config.map(Schema.decodeUnknownSync(RecordPersistenceBucketSchema)),
  );
  const region = yield* resolveAwsRegion;
  return { bucket, client: new S3Client({ ...options, region }) };
});

export const isMissingObject = (error: unknown) =>
  error instanceof NoSuchKey ||
  (typeof error === 'object' && error !== null && 'name' in error && error.name === 'NoSuchKey');
