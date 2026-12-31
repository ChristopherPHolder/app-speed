import { Schema } from 'effect';

const NonNegativeFinite = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

/** Limits Chrome applies while the audit runs. 0 means no limit. */
export const ThrottlingSchema = Schema.Struct({
  /** Added to every request, in milliseconds. */
  latencyMs: NonNegativeFinite,
  downloadKbps: NonNegativeFinite,
  uploadKbps: NonNegativeFinite,
  /** 1 is the speed of the machine, 4 is four times slower. */
  cpuSlowdown: Schema.Finite.check(Schema.isBetween({ minimum: 1, maximum: 20 })),
}).annotate({ identifier: 'Throttling' });
export type Throttling = typeof ThrottlingSchema.Type;
