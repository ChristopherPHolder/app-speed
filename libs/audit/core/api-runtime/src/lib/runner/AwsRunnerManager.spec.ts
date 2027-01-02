import { Effect, Layer } from 'effect';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AwsRunnerManagerLive } from './AwsRunnerManager.js';
import { RunnerManager } from './RunnerManager.js';
import { RunnerRegistry, RunnerRegistryLive } from './RunnerRegistry.js';

const ec2 = vi.hoisted(() => ({ state: 'running', sent: [] as Array<string>, stopFails: false }));

vi.mock('@aws-sdk/client-ec2', () => {
  class StopInstancesCommand {}
  class StartInstancesCommand {}
  class DescribeInstancesCommand {
    constructor(readonly input: { readonly InstanceIds: ReadonlyArray<string> }) {}
  }
  class EC2Client {
    async send(command: unknown) {
      if (command instanceof DescribeInstancesCommand) {
        const Instances = command.input.InstanceIds.map((InstanceId) => ({ InstanceId, State: { Name: ec2.state } }));
        return { Reservations: [{ Instances }] };
      }
      if (ec2.stopFails) throw new Error('Not allowed');
      ec2.sent.push(command instanceof StopInstancesCommand ? 'stop' : 'start');
      return {};
    }
  }
  return {
    DescribeInstancesCommand,
    EC2Client,
    StartInstancesCommand,
    StopInstancesCommand,
    waitUntilInstanceRunning: async () => ({ state: 'SUCCESS' }),
    waitUntilInstanceStopped: async () => ({ state: 'SUCCESS' }),
  };
});

const runnerId = 'ec2-i-049287bf43503d01e';
const program = Effect.gen(function* () {
  const registry = yield* RunnerRegistry;
  yield* registry.recordHeartbeat(runnerId, { state: 'BUSY' });
  yield* (yield* RunnerManager).stopUnresponsiveRunner;
  return yield* registry.listActiveRunners([runnerId]);
}).pipe(Effect.provide(AwsRunnerManagerLive.pipe(Layer.provideMerge(RunnerRegistryLive))));
const stopUnresponsive = () => Effect.runPromise(program);

describe('AwsRunnerManager', () => {
  beforeEach(() => {
    Object.assign(ec2, { state: 'running', sent: [], stopFails: false });
  });

  it('stops a running instance whose runner is silent and forgets its last heartbeat', async () => {
    expect(await stopUnresponsive()).toEqual([]);
    expect(ec2.sent).toEqual(['stop']);
  });

  it.each(['pending', 'stopping', 'stopped'])('leaves an instance alone that is %s', async (state) => {
    ec2.state = state;
    await stopUnresponsive();
    expect(ec2.sent).toEqual([]);
  });

  it('continues when the instance cannot be stopped, so that it is tried again later', async () => {
    ec2.stopFails = true;
    await expect(stopUnresponsive()).resolves.toHaveLength(1);
  });
});
