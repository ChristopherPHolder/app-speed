#!/usr/bin/env node
import { argv } from 'node:process';
import { NodeRuntime, NodeServices } from '@effect/platform-node';
import { UserFlowDriver } from '@app-speed/audit/user-flow/runner';
import { Effect, Layer } from 'effect';

import { cli } from './cli';

cli(argv.slice(2)).pipe(
  Effect.provide(Layer.provideMerge(UserFlowDriver.layer, NodeServices.layer)),
  NodeRuntime.runMain,
);
