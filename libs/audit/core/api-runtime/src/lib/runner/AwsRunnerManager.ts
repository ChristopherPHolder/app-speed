import {
  DescribeInstancesCommand,
  EC2Client,
  StartInstancesCommand,
  StopInstancesCommand,
  waitUntilInstanceRunning,
  waitUntilInstanceStopped,
} from '@aws-sdk/client-ec2';
import { Data, Effect, Exit, Layer, Option, Schema } from 'effect';
import { RunnerIdSchema, RunnerManager, type ActiveRunnerList } from './RunnerManager.js';
import { RunnerRegistry } from './RunnerRegistry.js';

const DEFAULT_WAIT_TIMEOUT_MS = 10 * 60 * 1000;
const AWS_RUNNER_REGION = 'eu-central-1';
const AWS_RUNNER_INSTANCE_IDS: ReadonlyArray<string> = ['i-049287bf43503d01e'];

const Ec2InstanceIdSchema = Schema.NonEmptyString.pipe(
  Schema.check(Schema.isPattern(/^i-[a-z0-9]+$/)),
  Schema.brand('Ec2InstanceId'),
);
const Ec2RunnerIdSchema = Schema.NonEmptyString.pipe(
  Schema.check(Schema.isPattern(/^ec2-i-[a-z0-9]+$/)),
  Schema.brand('Ec2RunnerId'),
);
const Ec2InstanceLifecycleStateSchema = Schema.Literals([
  'pending',
  'running',
  'shutting-down',
  'terminated',
  'stopping',
  'stopped',
  'unknown',
]);
const ActiveEc2InstanceLifecycleStateSchema = Schema.Literals(['pending', 'running']);

const Ec2InstanceStateSchema = Schema.Struct({
  instanceId: Ec2InstanceIdSchema,
  state: Ec2InstanceLifecycleStateSchema,
});

const AwsRunnerManagerConfigSchema = Schema.Struct({
  region: Schema.NonEmptyString,
  instanceIds: Schema.NonEmptyArray(Ec2InstanceIdSchema),
  startWaitTimeoutMs: Schema.Number.check(Schema.isGreaterThan(0)),
  stopWaitTimeoutMs: Schema.Number.check(Schema.isGreaterThan(0)),
});

type Ec2InstanceId = typeof Ec2InstanceIdSchema.Type;
type Ec2InstanceState = typeof Ec2InstanceStateSchema.Type;
type AwsRunnerManagerConfig = typeof AwsRunnerManagerConfigSchema.Type;

class AwsRunnerManagerError extends Data.TaggedError('AwsRunnerManagerError')<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

const awsRunnerManagerConfig = Schema.decodeUnknownSync(AwsRunnerManagerConfigSchema)({
  region: AWS_RUNNER_REGION,
  instanceIds: [...AWS_RUNNER_INSTANCE_IDS],
  startWaitTimeoutMs: DEFAULT_WAIT_TIMEOUT_MS,
  stopWaitTimeoutMs: DEFAULT_WAIT_TIMEOUT_MS,
});

const decodeRunnerId = (value: string) => Schema.decodeSync(RunnerIdSchema)(value);
const decodeEc2InstanceId = Schema.decodeUnknownExit(Ec2InstanceIdSchema);
const decodeEc2RunnerId = Schema.decodeUnknownExit(Ec2RunnerIdSchema);
const decodeEc2InstanceState = Schema.decodeUnknownExit(Ec2InstanceStateSchema);
const decodeActiveLifecycleState = Schema.decodeUnknownExit(ActiveEc2InstanceLifecycleStateSchema);
const toManagedRunnerId = (instanceId: Ec2InstanceId) => decodeRunnerId(`ec2-${instanceId}`);
const isActiveEc2InstanceState = (state: Ec2InstanceState['state']): boolean =>
  Exit.isSuccess(decodeActiveLifecycleState(state));

const parseManagedInstanceId = (runnerId: string): Option.Option<Ec2InstanceId> => {
  const maybeInstanceId = decodeEc2InstanceId(runnerId);
  if (Exit.isSuccess(maybeInstanceId)) {
    return Option.some(maybeInstanceId.value);
  }

  const maybeRunnerId = decodeEc2RunnerId(runnerId);
  if (Exit.isFailure(maybeRunnerId)) {
    return Option.none();
  }

  const instanceIdFromRunnerId = String(maybeRunnerId.value).slice('ec2-'.length);
  const decodedInstanceId = decodeEc2InstanceId(instanceIdFromRunnerId);
  return Exit.isSuccess(decodedInstanceId) ? Option.some(decodedInstanceId.value) : Option.none();
};

const describeInstances = (
  client: EC2Client,
  region: string,
  instanceIds: ReadonlyArray<Ec2InstanceId>,
): Effect.Effect<ReadonlyArray<Ec2InstanceState>, AwsRunnerManagerError> =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () => client.send(new DescribeInstancesCommand({ InstanceIds: [...instanceIds] })),
      catch: (error) =>
        new AwsRunnerManagerError({
          message: `Failed to describe EC2 instances (${instanceIds.join(', ')}) in ${region}: ${String(error)}`,
          cause: error,
        }),
    });

    const instances: Ec2InstanceState[] = [];
    for (const reservation of response.Reservations ?? []) {
      for (const instance of reservation.Instances ?? []) {
        if (instance.InstanceId !== undefined) {
          const decodedState = decodeEc2InstanceState({
            instanceId: instance.InstanceId,
            state: instance.State?.Name ?? 'unknown',
          });
          if (Exit.isFailure(decodedState)) {
            return yield* new AwsRunnerManagerError({
              message: `AWS returned invalid EC2 instance payload for ${instance.InstanceId}`,
            });
          }

          instances.push(decodedState.value);
        }
      }
    }

    return instances;
  });

const startInstance = (
  client: EC2Client,
  instanceId: Ec2InstanceId,
  startWaitTimeoutMs: number,
): Effect.Effect<void, AwsRunnerManagerError> =>
  Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () => client.send(new StartInstancesCommand({ InstanceIds: [instanceId] })),
      catch: (error) =>
        new AwsRunnerManagerError({
          message: `Failed to start instance ${instanceId}: ${String(error)}`,
          cause: error,
        }),
    });

    const waiter = yield* Effect.tryPromise({
      try: () =>
        waitUntilInstanceRunning(
          {
            client,
            maxWaitTime: Math.max(1, Math.ceil(startWaitTimeoutMs / 1000)),
          },
          { InstanceIds: [instanceId] },
        ),
      catch: (error) =>
        new AwsRunnerManagerError({
          message: `Failed while waiting for instance ${instanceId} to start: ${String(error)}`,
          cause: error,
        }),
    });

    if (waiter.state !== 'SUCCESS') {
      return yield* new AwsRunnerManagerError({
        message: `Instance ${instanceId} did not reach running state in time: waiter state=${waiter.state}`,
      });
    }
  });

const stopInstance = (
  client: EC2Client,
  instanceId: Ec2InstanceId,
  stopWaitTimeoutMs: number,
): Effect.Effect<void, AwsRunnerManagerError> =>
  Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () => client.send(new StopInstancesCommand({ InstanceIds: [instanceId] })),
      catch: (error) =>
        new AwsRunnerManagerError({
          message: `Failed to stop instance ${instanceId}: ${String(error)}`,
          cause: error,
        }),
    });

    const waiter = yield* Effect.tryPromise({
      try: () =>
        waitUntilInstanceStopped(
          {
            client,
            maxWaitTime: Math.max(1, Math.ceil(stopWaitTimeoutMs / 1000)),
          },
          { InstanceIds: [instanceId] },
        ),
      catch: (error) =>
        new AwsRunnerManagerError({
          message: `Failed while waiting for instance ${instanceId} to stop: ${String(error)}`,
          cause: error,
        }),
    });

    if (waiter.state !== 'SUCCESS') {
      return yield* new AwsRunnerManagerError({
        message: `Instance ${instanceId} did not reach stopped state in time: waiter state=${waiter.state}`,
      });
    }
  });

export const AwsRunnerManagerLive = Layer.effect(RunnerManager)(
  Effect.gen(function* () {
    const config: AwsRunnerManagerConfig = awsRunnerManagerConfig;
    const client = new EC2Client({ region: config.region });
    const runnerRegistry = yield* RunnerRegistry;

    const ensureRunnerActive = Effect.gen(function* () {
      const instances = yield* describeInstances(client, config.region, config.instanceIds);
      const activeInstances = instances.filter((instance) => isActiveEc2InstanceState(instance.state));
      yield* Effect.annotateCurrentSpan({
        'runner.manager.mode': 'aws',
        'runner.aws.region': config.region,
        'runner.aws.instance_count': config.instanceIds.length,
        'runner.aws.active_count': activeInstances.length,
      });

      if (activeInstances.length > 0) {
        return;
      }

      const targetInstanceId = config.instanceIds[0];
      yield* Effect.annotateCurrentSpan({
        'runner.aws.starting_instance_id': targetInstanceId,
      });
      yield* startInstance(client, targetInstanceId, config.startWaitTimeoutMs);
    }).pipe(
      Effect.withSpan('runner.manager.ensureActive'),
      Effect.catch((error) =>
        Effect.logError(error).pipe(
          Effect.andThen(Effect.annotateCurrentSpan({ 'runner.aws.start_error': String(error) })),
          Effect.asVoid,
        ),
      ),
    );

    const listActiveRunners = describeInstances(client, config.region, config.instanceIds).pipe(
      Effect.flatMap((instances) =>
        runnerRegistry.listActiveRunners(
          instances
            .filter((instance) => isActiveEc2InstanceState(instance.state))
            .map((instance) => String(toManagedRunnerId(instance.instanceId))),
        ),
      ),
      Effect.tap((runners: ActiveRunnerList) =>
        Effect.annotateCurrentSpan({
          'runner.manager.mode': 'aws',
          'runner.list_count': runners.length,
        }),
      ),
      Effect.withSpan('runner.manager.listActive'),
      Effect.catch((error) =>
        Effect.logError(error).pipe(
          Effect.andThen(Effect.annotateCurrentSpan({ 'runner.aws.list_error': String(error) })),
          Effect.as([] satisfies ActiveRunnerList),
        ),
      ),
    );

    const terminateRunner = (runnerId: string) =>
      Effect.gen(function* () {
        const parsedInstanceId = parseManagedInstanceId(runnerId);
        const isManaged = Option.isSome(parsedInstanceId) && config.instanceIds.includes(parsedInstanceId.value);
        yield* Effect.annotateCurrentSpan({
          'runner.manager.mode': 'aws',
          'runner.id': runnerId,
          'runner.aws.instance_id': Option.match(parsedInstanceId, {
            onNone: () => null,
            onSome: (instanceId) => instanceId,
          }),
          'runner.terminate_found': isManaged,
        });

        if (!isManaged) {
          return;
        }

        yield* stopInstance(client, parsedInstanceId.value, config.stopWaitTimeoutMs);
        yield* runnerRegistry.markTerminated(runnerId);
      }).pipe(
        Effect.withSpan('runner.manager.terminate'),
        Effect.catch((error) =>
          Effect.logError(error).pipe(
            Effect.andThen(Effect.annotateCurrentSpan({ 'runner.aws.terminate_error': String(error) })),
            Effect.asVoid,
          ),
        ),
      );

    const stopUnresponsiveRunner = Effect.gen(function* () {
      const instances = yield* describeInstances(client, config.region, config.instanceIds);
      for (const { instanceId, state } of instances) {
        if (state !== 'running') continue;
        yield* Effect.logWarning(`Instance ${instanceId} is running without reporting; stopping it`);
        yield* stopInstance(client, instanceId, config.stopWaitTimeoutMs);
        yield* runnerRegistry.markTerminated(String(toManagedRunnerId(instanceId)));
      }
    }).pipe(
      Effect.withSpan('runner.manager.stopUnresponsive'),
      Effect.catch((error) => Effect.logError(error)),
    );

    return {
      ensureRunnerActive,
      listActiveRunners,
      terminateRunner,
      stopUnresponsiveRunner,
    };
  }).pipe(Effect.withSpan('runner.manager.aws.init')),
);
