import {
  DescribeInstancesCommand,
  DescribeInstanceStatusCommand,
  GetConsoleOutputCommand,
  StartInstancesCommand,
  StopInstancesCommand,
  waitUntilInstanceRunning,
  waitUntilInstanceStopped,
} from '@aws-sdk/client-ec2';
import type { EC2Client } from '@aws-sdk/client-ec2';
import { Effect } from 'effect';

import { startInstanceIfNeeded, stopInstance } from './ec2';

vi.mock('@aws-sdk/client-ec2', () => {
  class DescribeInstancesCommand {
    constructor(readonly input: unknown) {}
  }

  class DescribeInstanceStatusCommand {
    constructor(readonly input: unknown) {}
  }

  class GetConsoleOutputCommand {
    constructor(readonly input: unknown) {}
  }

  class StartInstancesCommand {
    constructor(readonly input: unknown) {}
  }

  class StopInstancesCommand {
    constructor(readonly input: unknown) {}
  }

  return {
    DescribeInstancesCommand,
    DescribeInstanceStatusCommand,
    GetConsoleOutputCommand,
    StartInstancesCommand,
    StopInstancesCommand,
    waitUntilInstanceRunning: vi.fn(),
    waitUntilInstanceStopped: vi.fn(),
  };
});

const waitUntilInstanceRunningMock = vi.mocked(waitUntilInstanceRunning);
const waitUntilInstanceStoppedMock = vi.mocked(waitUntilInstanceStopped);

describe('ec2-ssm-cycle ec2 helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('waits for a stopping instance to stop before starting it again', async () => {
    const send = vi.fn().mockImplementation(async (command: unknown) => {
      if (command instanceof DescribeInstancesCommand) {
        return {
          Reservations: [
            {
              Instances: [
                {
                  InstanceId: 'i-123',
                  State: { Name: 'stopping' },
                },
              ],
            },
          ],
        };
      }

      if (command instanceof DescribeInstanceStatusCommand) {
        return { InstanceStatuses: [] };
      }

      if (command instanceof GetConsoleOutputCommand) {
        return {};
      }

      if (command instanceof StartInstancesCommand) {
        return {};
      }

      throw new Error(`Unexpected command: ${String(command)}`);
    });

    const client = { send } as unknown as EC2Client;

    waitUntilInstanceStoppedMock.mockResolvedValue({ state: 'SUCCESS' } as never);
    waitUntilInstanceRunningMock.mockResolvedValue({ state: 'SUCCESS' } as never);

    const result = await Effect.runPromise(startInstanceIfNeeded(client, 'eu-central-1', 'i-123', 60_000));

    expect(result).toEqual({ startedByExecutor: true });
    expect(waitUntilInstanceStoppedMock).toHaveBeenCalledTimes(1);
    expect(waitUntilInstanceRunningMock).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.any(StartInstancesCommand));
  });

  it('waits for pending instances to become running without starting them again', async () => {
    const send = vi.fn().mockImplementation(async (command: unknown) => {
      if (command instanceof DescribeInstancesCommand) {
        return {
          Reservations: [
            {
              Instances: [
                {
                  InstanceId: 'i-123',
                  State: { Name: 'pending' },
                },
              ],
            },
          ],
        };
      }

      if (command instanceof DescribeInstanceStatusCommand) {
        return { InstanceStatuses: [] };
      }

      if (command instanceof GetConsoleOutputCommand) {
        return {};
      }

      throw new Error(`Unexpected command: ${String(command)}`);
    });

    const client = { send } as unknown as EC2Client;

    waitUntilInstanceRunningMock.mockResolvedValue({ state: 'SUCCESS' } as never);

    const result = await Effect.runPromise(startInstanceIfNeeded(client, 'eu-central-1', 'i-123', 60_000));

    expect(result).toEqual({ startedByExecutor: false });
    expect(waitUntilInstanceRunningMock).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalledWith(expect.any(StartInstancesCommand));
  });

  it('reports waiter failures with the observed instance state', async () => {
    const send = vi.fn().mockImplementation(async (command: unknown) => {
      if (command instanceof DescribeInstancesCommand) {
        return {
          Reservations: [
            {
              Instances: [
                {
                  InstanceId: 'i-123',
                  State: { Name: 'pending' },
                },
              ],
            },
          ],
        };
      }

      if (command instanceof DescribeInstanceStatusCommand) {
        return { InstanceStatuses: [] };
      }

      if (command instanceof GetConsoleOutputCommand) {
        return {};
      }

      if (command instanceof StopInstancesCommand) {
        return {};
      }

      throw new Error(`Unexpected command: ${String(command)}`);
    });

    const client = { send } as unknown as EC2Client;

    waitUntilInstanceRunningMock.mockRejectedValue({
      state: 'FAILURE',
      reason: {
        Reservations: [
          {
            Instances: [
              {
                State: { Name: 'stopping' },
                StateReason: { Message: 'Client.UserInitiatedShutdown: User initiated shutdown' },
                StateTransitionReason: 'User initiated (2026-03-13 08:04:36 GMT)',
              },
            ],
          },
        ],
      },
    });

    await expect(Effect.runPromise(startInstanceIfNeeded(client, 'eu-central-1', 'i-123', 60_000))).rejects.toThrow(
      'Failed while waiting for instance i-123 to become running: waiter state=FAILURE, instance state=stopping',
    );
  });

  it('reports timeout failures with a latest EC2 snapshot', async () => {
    const send = vi.fn().mockImplementation(async (command: unknown) => {
      if (command instanceof DescribeInstancesCommand) {
        return {
          Reservations: [
            {
              Instances: [
                {
                  InstanceId: 'i-123',
                  State: { Name: 'pending' },
                  StateReason: { Message: 'Instance is still booting' },
                  StateTransitionReason: 'User initiated (2026-03-13 08:04:36 GMT)',
                  LaunchTime: new Date('2026-03-13T08:04:33.000Z'),
                },
              ],
            },
          ],
        };
      }

      if (command instanceof DescribeInstanceStatusCommand) {
        return {
          InstanceStatuses: [
            {
              InstanceId: 'i-123',
              SystemStatus: { Status: 'initializing' },
              InstanceStatus: { Status: 'initializing' },
              Events: [{ Code: 'instance-reboot', Description: 'Instance reboot scheduled' }],
            },
          ],
        };
      }

      if (command instanceof GetConsoleOutputCommand) {
        return {
          Output: Buffer.from('systemd[1]: Reached target Multi-User System.', 'utf8').toString('base64'),
        };
      }

      throw new Error(`Unexpected command: ${String(command)}`);
    });

    const client = { send } as unknown as EC2Client;

    waitUntilInstanceRunningMock.mockResolvedValue({
      state: 'TIMEOUT',
      observedResponses: { '200: OK': 8 },
    } as never);

    await expect(Effect.runPromise(startInstanceIfNeeded(client, 'eu-central-1', 'i-123', 60_000))).rejects.toThrow(
      'Failed while waiting for instance i-123 to become running: waiter state=TIMEOUT, observed responses=200: OK x8, latest snapshot: instance state=pending, state reason=Instance is still booting, transition reason=User initiated (2026-03-13 08:04:36 GMT), system status=initializing, instance status=initializing',
    );
  });

  it('runs an expected bootstrap shutdown cycle before the deployment boot', async () => {
    vi.useFakeTimers();
    try {
      const states: Array<'stopped' | 'pending' | 'running' | 'stopping' | 'stopped'> = [
        'stopped',
        'stopped',
        'pending',
        'running',
        'stopping',
        'stopped',
      ];

      const send = vi.fn().mockImplementation(async (command: unknown) => {
        if (command instanceof DescribeInstancesCommand) {
          return {
            Reservations: [
              {
                Instances: [
                  {
                    InstanceId: 'i-123',
                    State: { Name: states.shift() ?? 'stopped' },
                  },
                ],
              },
            ],
          };
        }

        if (command instanceof DescribeInstanceStatusCommand) {
          return { InstanceStatuses: [] };
        }

        if (command instanceof GetConsoleOutputCommand) {
          return {
            Output: Buffer.from('docker[1]: starting previous runner container', 'utf8').toString('base64'),
          };
        }

        if (command instanceof StartInstancesCommand) {
          return {};
        }

        throw new Error(`Unexpected command: ${String(command)}`);
      });

      const client = { send } as unknown as EC2Client;

      waitUntilInstanceRunningMock.mockResolvedValue({ state: 'SUCCESS' } as never);

      const resultPromise = Effect.runPromise(startInstanceIfNeeded(client, 'eu-central-1', 'i-123', 60_000, true));
      await vi.advanceTimersByTimeAsync(20_000);
      const result = await resultPromise;

      expect(result).toEqual({ startedByExecutor: true });
      expect(waitUntilInstanceRunningMock).toHaveBeenCalledTimes(1);
      expect(waitUntilInstanceStoppedMock).not.toHaveBeenCalled();
      expect(send.mock.calls.filter(([command]) => command instanceof StartInstancesCommand)).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  const runningInstance = (health: string, statesAfterStop: string[] = []) => {
    const sent: string[] = [];
    let stopped = false;
    const send = vi.fn(async (command: unknown) => {
      if (command instanceof DescribeInstancesCommand) {
        const name = stopped ? statesAfterStop.shift() : 'running';
        return { Reservations: [{ Instances: [{ InstanceId: 'i-123', State: { Name: name } }] }] };
      }
      if (command instanceof DescribeInstanceStatusCommand)
        return {
          InstanceStatuses: [
            { InstanceId: 'i-123', InstanceStatus: { Status: health }, SystemStatus: { Status: 'ok' } },
          ],
        };
      if (command instanceof GetConsoleOutputCommand)
        return { Output: 'login: 10.0.0.1\nOut of memory: Killed process 42 (chrome)\n' };
      if (command instanceof StopInstancesCommand) {
        stopped = true;
        sent.push('stop');
        return {};
      }
      if (command instanceof StartInstancesCommand) {
        sent.push('start');
        return {};
      }
      throw new Error(`Unexpected command: ${String(command)}`);
    });
    return { client: { send } as unknown as EC2Client, sent };
  };

  it('leaves a healthy running instance alone', async () => {
    const { client, sent } = runningInstance('ok');
    await expect(Effect.runPromise(startInstanceIfNeeded(client, 'eu-central-1', 'i-123', 60_000))).resolves.toEqual({
      startedByExecutor: false,
    });
    expect(sent).toEqual([]);
  });

  it.each([
    ['it stopped', ['stopping', 'stopped']],
    ['the API already started it again', ['stopping', 'pending']],
  ])('restarts an impaired instance and keeps it running when %s', async (_, states) => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const { client, sent } = runningInstance('impaired', states);
      waitUntilInstanceRunningMock.mockResolvedValue({ state: 'SUCCESS' } as never);
      const result = Effect.runPromise(startInstanceIfNeeded(client, 'eu-central-1', 'i-123', 60_000));
      await vi.advanceTimersByTimeAsync(15_000);
      await expect(result).resolves.toEqual({ startedByExecutor: false });
      expect(sent).toEqual(['stop', 'start']);
      const logged = log.mock.calls.flat().join(' ');
      expect(logged).toContain('Out of memory: Killed process 42');
      expect(logged).not.toContain('10.0.0.1');
    } finally {
      log.mockRestore();
      vi.useRealTimers();
    }
  });

  it('fails when an impaired instance does not stop', async () => {
    vi.useFakeTimers();
    try {
      const { client, sent } = runningInstance('impaired', Array(20).fill('stopping'));
      const result = Effect.runPromise(startInstanceIfNeeded(client, 'eu-central-1', 'i-123', 60_000));
      const failure = expect(result).rejects.toThrow('Instance i-123 did not stop within 60000ms');
      await vi.advanceTimersByTimeAsync(61_000);
      await failure;
      expect(sent).toEqual(['stop']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits for stop completion after issuing StopInstancesCommand', async () => {
    const send = vi.fn().mockImplementation(async (command: unknown) => {
      if (command instanceof StopInstancesCommand) {
        return {};
      }

      throw new Error(`Unexpected command: ${String(command)}`);
    });

    const client = { send } as unknown as EC2Client;
    waitUntilInstanceStoppedMock.mockResolvedValue({ state: 'SUCCESS' } as never);

    await Effect.runPromise(stopInstance(client, 'eu-central-1', 'i-123', 60_000));

    expect(waitUntilInstanceStoppedMock).toHaveBeenCalledTimes(1);
  });
});
