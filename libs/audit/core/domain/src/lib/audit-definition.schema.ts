import { Schema } from 'effect';

import { DeviceSchema } from './shared/device-type';
import { ThrottlingSchema } from './shared/throttling';

const NonNegativeIntSchema = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const NonNegativeIntFromStringSchema = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
).annotate({ identifier: 'NonNegativeIntFromString' });

export const AuditTimeoutSchema = Schema.optional(
  Schema.Union([NonNegativeIntSchema, NonNegativeIntFromStringSchema]).annotate({
    identifier: 'AuditTimeout',
  }),
);

export const AuditDefinitionBaseSchema = Schema.Struct({
  title: Schema.NonEmptyString,
  device: DeviceSchema,
  timeout: AuditTimeoutSchema,
  /** Applies to every measurement. Without it, Lighthouse simulates its device preset and traces are not throttled. */
  throttling: Schema.optional(ThrottlingSchema),
});

export type AuditDefinitionBase = typeof AuditDefinitionBaseSchema.Type;
