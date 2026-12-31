import { Config, Effect, Layer, Match } from 'effect';

import { AwsS3RecordPersistenceService } from './aws-s3';
import { InMemoryRecordPersistenceService } from './in-memory';

export const recordPersistenceMode = Config.Literals(['memory', 's3'], 'RECORD_PERSISTENCE_MODE').pipe(
  Config.withDefault('memory' as const),
);

export const RecordPersistenceLive = Layer.unwrap(
  Effect.gen(function* () {
    const mode = yield* recordPersistenceMode;
    return Match.value(mode).pipe(
      Match.when('s3', () => AwsS3RecordPersistenceService),
      Match.when('memory', () => InMemoryRecordPersistenceService),
      Match.exhaustive,
    );
  }),
);
