import { Effect, Layer } from 'effect';

import { recordPersistenceMode } from '../record/live';
import { AwsS3AuditFileStoreLive } from './aws-s3';
import { TemporaryAuditFileStoreLive } from './disk';

/** Files are kept where the records are kept. */
export const AuditFileStoreLive = Layer.unwrap(
  Effect.map(recordPersistenceMode, (mode) => (mode === 's3' ? AwsS3AuditFileStoreLive : TemporaryAuditFileStoreLive)),
);
