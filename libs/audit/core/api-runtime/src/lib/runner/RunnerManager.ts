import { Context, Effect, Schema } from 'effect';

export const RunnerIdSchema = Schema.NonEmptyString.pipe(Schema.brand('RunnerId'));
export const ActiveRunnerListSchema = Schema.Array(
  Schema.Struct({
    id: RunnerIdSchema,
    lastHeartbeatAt: Schema.Date,
  }),
);
export type ActiveRunnerList = typeof ActiveRunnerListSchema.Type;

export class RunnerManager extends Context.Service<
  RunnerManager,
  {
    ensureRunnerActive: Effect.Effect<void, never>;
    listActiveRunners: Effect.Effect<ActiveRunnerList, never>;
    terminateRunner: (runnerId: string) => Effect.Effect<void, never>;
    /** Stops a runner that counts as running but no longer reports, so that `ensureRunnerActive` can start it again. */
    stopUnresponsiveRunner: Effect.Effect<void, never>;
  }
>()('RunnerManager') {}
