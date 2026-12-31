import { HttpServerRequest, HttpServerResponse } from 'effect/http';
import { HttpApiBuilder, HttpApiError } from 'effect/http-api';
import { Duration, Effect, Option, Schedule, Stream, Schema } from 'effect';

import { Identity } from '@app-speed/platform/identity';
import { WorkspaceStore } from '@app-speed/workspace/api-runtime';
import { AuditNotFoundError } from '@app-speed/audit/core/api-contract';
import { auditRequestProject, scopedHistoryHandler, RunnerLifecycle } from '@app-speed/audit/core/api-runtime';
import { AuditFileStore, AuditRepo, type AuditRunId } from '@app-speed/audit/core/persistence';
import { UserFlowApi } from '@app-speed/audit/user-flow/api-contract';
import {
  getPartialResults,
  UserFlowFailureSchema,
  USER_FLOW_AUDIT_KIND,
  USER_FLOW_AUDIT_KIND_LITERAL,
  withoutFiles,
} from '@app-speed/audit/user-flow/domain';
import { UserFlowAuditRepo, UserFlowAuditScheduler } from '@app-speed/audit/user-flow/persistence';

type AuditSnapshot = {
  status: 'SCHEDULED' | 'IN_PROGRESS' | 'COMPLETE';
  position: number;
  resultStatus: 'SUCCESS' | 'FAILURE' | null;
};

type AuditSseEvent =
  | { event: 'position'; data: { auditId: string; position: number } }
  | { event: 'status'; data: { auditId: string; status: AuditSnapshot['status'] } }
  | { event: 'result'; data: { auditId: string; status: 'SUCCESS' | 'FAILURE' } }
  | { event: 'heartbeat'; data: { auditId: string } };

const encoder = new TextEncoder();
const encodeSse = (event: AuditSseEvent) =>
  encoder.encode(`event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`);

const normalizeError = (error: unknown) => {
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>;
    const failure = Schema.decodeUnknownSync(UserFlowFailureSchema)({
      ...record,
      name: typeof record['name'] === 'string' ? record['name'] : 'Error',
      message: typeof record['message'] === 'string' ? record['message'] : 'Unknown error',
    });
    return {
      stack: typeof record['stack'] === 'string' ? record['stack'] : '',
      name: failure.name,
      message: failure.message,
      ...(failure.diagnostics ? { diagnostics: failure.diagnostics } : {}),
      partialResults: getPartialResults(failure),
    };
  }
  return { name: 'Error', message: typeof error === 'string' ? error : 'Unknown error', stack: '' };
};

const requireUserFlowRun = (id: AuditRunId) =>
  Effect.gen(function* () {
    const projectId = yield* auditRequestProject();
    const repo = yield* AuditRepo;
    const run = yield* repo.getRunById(id);
    if (run === null || run.kind !== USER_FLOW_AUDIT_KIND_LITERAL || run.projectId !== projectId) {
      return yield* new AuditNotFoundError({ id });
    }
    return run;
  });

export const UserFlowAuditGroupLive = HttpApiBuilder.group(UserFlowApi, 'userFlowAudit', (handlers) =>
  Effect.gen(function* () {
    const identity = yield* Identity;
    const workspaceStore = yield* WorkspaceStore;
    const scheduler = yield* UserFlowAuditScheduler;
    const repo = yield* AuditRepo;
    const userFlowRepo = yield* UserFlowAuditRepo;
    const files = yield* AuditFileStore;
    const runnerLifecycle = yield* RunnerLifecycle;

    return handlers
      .handle(
        'scheduleUserFlowAudit',
        Effect.fn('api.userFlowAudit.schedule')((request) =>
          Effect.gen(function* () {
            const projectId = yield* auditRequestProject();
            const auditId = yield* scheduler.schedule(request.payload, projectId);
            const auditQueuePosition = yield* repo.getQueuePosition(auditId);
            yield* runnerLifecycle.requestActivation;
            return { auditId, auditQueuePosition: auditQueuePosition ?? 0 };
          }).pipe(
            Effect.withSpan('api.userFlowAudit.schedule'),
            Effect.catchTag('QueryError', () => new HttpApiError.BadRequest()),
          ),
        ),
      )
      .handle(
        'findUserFlowAuditById',
        Effect.fn('api.userFlowAudit.findById')((request) =>
          Effect.gen(function* () {
            const run = yield* requireUserFlowRun(request.params.id);
            const audit = yield* userFlowRepo.getDefinition(run.templateId);
            if (audit === null) {
              return yield* new AuditNotFoundError({ id: request.params.id });
            }
            return { status: run.status, audit, auditQueuePosition: (yield* repo.getQueuePosition(run.id)) ?? 0 };
          }).pipe(
            Effect.catchTag('QueryError', () => new HttpApiError.BadRequest()),
            Effect.catchTag('SchemaError', () => new HttpApiError.BadRequest()),
          ),
        ),
      )
      .handle(
        'watchById',
        Effect.fn('api.userFlowAudit.watchById')((request) =>
          Effect.gen(function* () {
            const httpRequest = yield* HttpServerRequest.HttpServerRequest;
            const auditId = request.params.id;
            yield* requireUserFlowRun(auditId);
            const snapshot = Effect.gen(function* () {
              const run = yield* requireUserFlowRun(auditId);
              const position = yield* repo.getQueuePosition(auditId);
              const result = run.status === 'COMPLETE' ? yield* repo.getResultByRunId(auditId) : null;
              return {
                status: run.status,
                position: position ?? 0,
                resultStatus: result?.status ?? null,
              } satisfies AuditSnapshot;
            });
            const stream = Stream.fromEffectSchedule(snapshot, Schedule.fixed(Duration.seconds(1))).pipe(
              Stream.mapAccum(
                (): AuditSnapshot | null => null,
                (previous, next) => {
                  const events: AuditSseEvent[] = [];
                  if (!previous || next.position !== previous.position) {
                    events.push({ event: 'position', data: { auditId, position: next.position } });
                  }
                  if (!previous || next.status !== previous.status) {
                    events.push({ event: 'status', data: { auditId, status: next.status } });
                  }
                  if (next.resultStatus && (!previous || next.resultStatus !== previous.resultStatus)) {
                    events.push({ event: 'result', data: { auditId, status: next.resultStatus } });
                  }
                  if (events.length === 0) events.push({ event: 'heartbeat', data: { auditId } });
                  return [next, events];
                },
              ),
              Stream.takeUntil((event) => event.event === 'result'),
              Stream.map(encodeSse),
              Stream.provideService(AuditRepo, repo),
              Stream.provideService(HttpServerRequest.HttpServerRequest, httpRequest),
              Stream.provideService(Identity, identity),
              Stream.provideService(WorkspaceStore, workspaceStore),
            );
            return HttpServerResponse.stream(stream, {
              contentType: 'text/event-stream',
              headers: { 'Cache-Control': 'no-cache', Connection: 'keep-alive' },
            });
          }).pipe(
            Effect.catchTag('QueryError', () => new HttpApiError.BadRequest()),
            Effect.catchTag('SchemaError', () => new HttpApiError.BadRequest()),
          ),
        ),
      )
      .handle(
        'resultById',
        Effect.fn('api.userFlowAudit.resultById')((request) =>
          Effect.gen(function* () {
            yield* requireUserFlowRun(request.params.id);
            const result = yield* userFlowRepo.getResultByRunId(request.params.id);
            if (result === null) return yield* new HttpApiError.NotFound();
            if (result.status === 'FAILURE') return { status: 'FAILURE', error: normalizeError(result.error) } as const;
            const [first, ...rest] = result.results;
            return { status: 'SUCCESS', results: [withoutFiles(first), ...rest.map(withoutFiles)] } as const;
          }).pipe(
            Effect.catchTag('QueryError', () => new HttpApiError.BadRequest()),
            Effect.catchTag('SchemaError', () => new HttpApiError.BadRequest()),
          ),
        ),
      )
      .handle(
        'reportById',
        Effect.fn('api.userFlowAudit.reportById')((request) =>
          Effect.gen(function* () {
            yield* requireUserFlowRun(request.params.id);
            const result = yield* userFlowRepo.getResultByRunId(request.params.id);
            if (result === null || result.status !== 'SUCCESS') return yield* new HttpApiError.NotFound();
            const lighthouse = result.results.find((measurement) => measurement.type === 'lighthouse');
            if (lighthouse === undefined) return yield* new HttpApiError.NotFound();
            return lighthouse.reportHtml;
          }).pipe(
            Effect.catchTag('QueryError', () => new HttpApiError.BadRequest()),
            Effect.catchTag('SchemaError', () => new HttpApiError.BadRequest()),
          ),
        ),
      )
      .handle(
        'traceByFile',
        Effect.fn('api.userFlowAudit.traceByFile')((request) =>
          Effect.gen(function* () {
            const { id, file } = request.params;
            yield* requireUserFlowRun(id);
            const trace = yield* files.get({ auditId: id, file });
            if (Option.isNone(trace)) return yield* new HttpApiError.NotFound();
            return HttpServerResponse.stream(trace.value.content, {
              contentType: 'application/gzip',
              contentLength: trace.value.sizeBytes,
            });
          }).pipe(
            Effect.tapErrorTag('AuditFileStoreError', (error) => Effect.logError('Reading a trace failed', error)),
            Effect.catchTag(['QueryError', 'SchemaError', 'AuditFileStoreError'], () => new HttpApiError.BadRequest()),
          ),
        ),
      )
      .handle('history', scopedHistoryHandler(USER_FLOW_AUDIT_KIND));
  }),
);
