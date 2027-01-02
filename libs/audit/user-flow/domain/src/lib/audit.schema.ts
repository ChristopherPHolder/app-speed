import { Schema } from 'effect';
import {
  AuditAddCookieStepSchema,
  AuditClearCacheStepSchema,
  AuditCustomRunnerStepSchema,
  AuditDefinitionBaseSchema,
  AuditWaitForNetworkIdleStepSchema,
  AuditWaitForTimeStepSchema,
  PuppeteerReplayRunnerStepSchema,
  PuppeteerReplayStepSchema,
} from '@app-speed/audit/core/domain';

import { UserflowRunnerStepSchema, UserflowStepSchema } from './lighthouse-userflow/lighthouse-userflow-step';
import { measurementProblem } from './measurement-steps';
import { TraceRunnerStepSchema, TraceStepSchema } from './trace/trace-step';

export const UserFlowAuditStepSchema = Schema.Union([
  PuppeteerReplayStepSchema,
  UserflowStepSchema,
  TraceStepSchema,
  AuditClearCacheStepSchema,
  AuditAddCookieStepSchema,
  AuditWaitForTimeStepSchema,
  AuditWaitForNetworkIdleStepSchema,
]).pipe(
  Schema.annotate({
    title: 'AuditStep',
  }),
);

const RunnerStepSchema = Schema.Union([
  UserflowRunnerStepSchema,
  TraceRunnerStepSchema,
  AuditCustomRunnerStepSchema,
  PuppeteerReplayRunnerStepSchema,
]);

export type UserFlowAuditStep = typeof UserFlowAuditStepSchema.Type;
const RunnerStepsSchema = Schema.NonEmptyArray(RunnerStepSchema);

const AuditStepsSchema = Schema.NonEmptyArray(UserFlowAuditStepSchema);

export const UserFlowAuditDefinitionSchema = Schema.Struct({
  ...AuditDefinitionBaseSchema.fields,
  steps: AuditStepsSchema.pipe(
    Schema.check(Schema.makeFilter((steps) => measurementProblem(steps) ?? true)),
    Schema.annotate({ title: 'AuditSteps' }),
  ),
}).pipe(Schema.annotate({ title: 'Audit' }));

export type UserFlowAuditDefinition = typeof UserFlowAuditDefinitionSchema.Type;

/** An audit that was scheduled before. It may break rules that were added since, such as one type of measurement. */
export const StoredUserFlowAuditDefinitionSchema = Schema.Struct({
  ...UserFlowAuditDefinitionSchema.fields,
  steps: AuditStepsSchema.pipe(Schema.annotate({ title: 'StoredAuditSteps' })),
}).pipe(Schema.annotate({ title: 'StoredAudit' }));

/**
 * The Puppeteer Replay Userflow Runner Schema parseable and executable by puppeteer replay when decoded.
 */
export const PuppeteerReplayUserflowRunnerSchema = Schema.Struct({
  ...UserFlowAuditDefinitionSchema.fields,
  steps: RunnerStepsSchema.pipe(Schema.annotate({ title: 'RunnerSteps' })),
});
