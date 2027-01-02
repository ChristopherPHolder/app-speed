# Design Document: User Flow Audit Feature

Status: Active
Owner: Christopher Holder
Last Updated: 2026-07-31

The feature we are designing is the User Flow Audit feature.
This document is the main design doc for the feature.

## Summary

This document defines the architecture for scheduling user flow audits, executing them on separate runner processes, and streaming progress back to the client. It targets a local-first developer experience while supporting production runners hosted on EC2 that can be started and stopped on demand. The API is the control plane, and runners pull work from the API over HTTP.

## Terms

An audit is a **journey** with **measurements** (see [ADR-0010](adr/ADR-0010-audit-measurements.md)):

- The journey is the ordered list of steps, such as navigate, click or wait.
- Measurement steps mark what is recorded along the journey: `lighthouse` steps, or a `trace` between a `startTrace` and
  a `stopTrace` step. An audit uses one of the two, never both. Measurements run one after another and cannot overlap.
- A successful run has an ordered list of **typed results**. All Lighthouse steps in an audit form one `lighthouse`
  result, and each trace is a `trace` result of its own. The `type` of a result selects how it is stored and which viewer
  shows it.
- The measurement type of an audit is derived from its steps when it is scheduled and stored with its template, as a list
  with one entry. Audits from before an audit had to choose one type can have both. They can still be opened, because
  reading an audit does not check this rule.
- `throttling` in the audit definition sets the network and CPU speed for every measurement, next to `device`. Without it,
  Lighthouse simulates the conditions of its device preset and traces run at full speed. Lighthouse applies it
  itself when it measures, so steps between measurements can run at full speed. A trace audit is throttled from start to
  end.

## Goals

- Allow a user to submit an audit and receive a unique audit/run id.
- Provide real-time progress updates that include queue position and run status.
- Execute audits in a separate runner process locally and on EC2 in production.
- Store audit inputs, status, and results in the database.
- Keep the client insulated from direct runner communication.

## Non-Goals

- Multi-tenant authorization, billing, or quota policies.
- UI design details beyond API contracts and event shapes.
- Full autoscaling policies across multiple EC2 instance pools.

## Current Code Locations

- `apps/api` is the application shell for the Effect-based control plane.
- `libs/audit/core/api-runtime` owns runner control, lifecycle orchestration, and reusable HTTP contract fragments.
- `libs/audit/core/persistence` owns the global FIFO queue, shared run lifecycle, and terminal failures.
- `libs/audit/user-flow/api-runtime` owns the complete public user-flow API group and SSE progress.
- `libs/audit/user-flow/persistence` owns user-flow templates, successful results, and report records.
- `apps/runner` is the application shell for the runner process.
- `libs/audit/core/runner` owns queue polling, heartbeat/shutdown, browser sessions, Replay execution, and shared steps.
- `libs/audit/user-flow/runner` owns Lighthouse configuration, trace recording, measurement steps, flow execution, and reports.
- `libs/audit/user-flow/{feature-builder,feature-viewer,portal-data-access}` own the portal-facing user-flow experience.
- `apps/api`, `apps/runner`, and `apps/portal` compose the installed audit features.

## Proposed Architecture

The system is split into a control plane (API) and one or more runners. The API owns scheduling, progress reporting, and the API contract. Runners execute audits and report results. A `RunnerManager` service ensures a runner is active when work exists.

```mermaid
flowchart LR
  Client["Client (Angular)"] -->|HTTP schedule/status/result| ApiClient["API"]
  Client -->|SSE progress| ApiClient
  ApiClient --> DB[(Database)]
  subgraph ControlPlane["API Process"]
    ApiClient
    RunnerMgr["Runner Manager"]
  end
  RunnerMgr --> Runner["Runner Process(es)"]
  Runner -->|Claim/complete/heartbeat| ApiClient
```

## Orchestration Approach

Pull-based runner orchestration with a dedicated `RunnerManager`.

- Runners are separate processes (local) or separate hosts (production).
- The API starts a runner when the queue transitions from empty to non-empty.
- Runners call the API to claim work, report results, and send heartbeats.
- Each runner processes one audit at a time to avoid result variability.

## Core Data Model

These records are implemented across `libs/audit/core/persistence` and `libs/audit/user-flow/persistence`.

- `AuditTemplate` stores shared template identity, feature kind and measurement type; user-flow definitions live in a one-to-one subtype.
- `AuditRun` tracks status and timestamps.
- `AuditResult` stores terminal status and generic error data.
- `CronAudit` stores the schedule and state of a repeated audit. `CronCheck` is one scheduled execution, and links its
  runs. `CronCheckMetric` holds the median, lowest and highest value of each metric per step.
- `UserFlowAuditResult` references its shared result one-to-one and stores Lighthouse result/report record keys.
- `Runner` tracks active runners and heartbeats.

Supported status values:

- Run status: `SCHEDULED`, `IN_PROGRESS`, `COMPLETE`.
- Result status: `SUCCESS`, `FAILURE`.

## API Contracts

All client communication is HTTP, with SSE for progress. This keeps the browser API simple and is easy to use from Angular.

### Submit Audit

- `POST /api/audits/user-flow/schedule`
- Request body: `ReplayUserflowAudit`.
- Response: `{ auditId, auditQueuePosition }`.

### Status + Result

- `GET /api/audits/user-flow/:id` returns `{ status }`.
- `GET /api/audits/user-flow/:id/result` returns `{ status, results }` on success. Each result has a `type`, for example
  `{ type: "lighthouse", flowResult }`.
- `GET /api/audits/user-flow/:id/result` returns `{ status, error }` on failure. `error.partialResults` lists the results
  that were completed before the failure.
- `GET /api/audits/user-flow/:id/report` returns the Lighthouse HTML report, or 404 for an audit without Lighthouse steps.
- `GET /api/audits/user-flow/:id/traces/:file` returns a trace as a gzipped Chrome trace file. `file` comes from the
  `trace` result. The portal analyses the trace in the browser, so the API never reads it.

### Share Links

- `PUT /api/audits/user-flow/:id/share` returns `{ shareToken }` for a project audit, and `DELETE` stops sharing it.
  Both need a workspace admin or the audit's creator. `canShare` in `GET /api/audits/user-flow/:id` says who qualifies.
- `GET /api/audits/user-flow/:id/summary` returns `{ status, title, device, auditQueuePosition }`, without the steps.
- The summary, progress, result, report and trace endpoints accept the token in the `x-share-token` header instead of an
  account. See [ADR-0011](adr/ADR-0011-audit-share-links.md).
- AI clients use the MCP tools `share_user_flow_audit` and `stop_sharing_user_flow_audit`.

### Cron Audits

A Cron Audit repeats an audit and charts its metrics. See [ADR-0012](adr/ADR-0012-cron-audits.md). Every endpoint needs
a project, and changing one needs a workspace admin or its creator.

- `GET /api/audits/cron` lists the Cron Audits of the project, with their last check and the metrics that changed.
- `POST /api/audits/cron` takes `{ auditId, intervalHours, samples, pauseAfterFailures }` and returns `{ cronAuditId }`.
  The audit must be a successful Lighthouse audit of the project.
- `GET`, `PATCH` and `DELETE /api/audits/cron/:id` read, change and delete one. `PATCH` accepts settings or the `auditId`
  of another journey.
- `POST /api/audits/cron/:id/pause` and `/resume`. Resuming starts a check.
- `GET /api/audits/cron/:id/series?step=&days=` returns the values of one step over 7, 30 or 90 days.
- `GET /api/audits/cron/:id/checks?cursor=` returns the checks with their runs, newest first.

### Progress Stream (SSE)

- `GET /api/audits/user-flow/:id/events` returns `text/event-stream`.
- Events include queue position and lifecycle status.
- Sample event shape:

```text
event: position
data: {"runId":"abc","position":2}

event: status
data: {"runId":"abc","status":"IN_PROGRESS"}

event: result
data: {"runId":"abc","status":"SUCCESS"}
```

## Queue Position Semantics

Queue position should be stable and derived from the durable queue, not in-memory data.

- The position is the count of `SCHEDULED` audits ahead of the run, ordered by creation time and ID.
- When a run moves to `IN_PROGRESS`, it is no longer counted in the queue.
- SSE should emit a new `position` event whenever the count changes.
- Queue position must remain consistent regardless of the number of active runners.

## Runner Lifecycle

The runner lifecycle is managed by a `RunnerManager` interface with local and AWS-backed implementations.
The system must support multiple concurrent runners while still operating correctly with a single runner.

Each runner processes exactly one audit at a time to prevent result variability.

Motivation: Lighthouse warns against concurrent runs on the same machine due to resource contention. See [Lighthouse variability guidance](https://github.com/GoogleChrome/lighthouse/blob/main/docs/variability.md#run-on-adequate-hardware).

> DO NOT collect multiple Lighthouse reports at the same time on the same machine. Concurrent runs can skew performance results due to resource contention. When it comes to Lighthouse runs, scaling horizontally is better than scaling vertically (i.e. run with 4 n2-standard-2 instead of 1 n2-standard-8).

### Local

- The API starts a runner process when the first audit is scheduled.
- The runner exits after it drains the queue or after a 1 minute idle timeout.
- The runner uses the same API as production to keep behavior aligned.
- The local `RunnerManager` uses Effect `Command` + `CommandExecutor` to spawn the runner process.
- Accepted dev spawn: `pnpm exec nx run runner:execute`.

### EC2

- The API starts a stopped EC2 instance when the queue transitions from empty to non-empty.
- Runners register with the API and begin processing.
- When the queue is empty for 1 minute, the runner self-terminates or the API shuts it down via the AWS SDK.
- The container may not use all memory of the machine, so a page that needs too much is killed and fails its audit.
- A runner that is needed but sends no heartbeat for 10 minutes is stopped and started again by the API, because
  nothing on a frozen machine can recover it. Its audit counts as abandoned and the queue continues.

## Runner to API Communication

The runner needs a controlled interface to claim work and report results.

### Runner API (HTTP)

- `POST /api/runner/claim` returns the shared audit ID, feature kind, and an opaque definition payload.
- `PUT /api/runner/files/:auditId/:file` stores a file of the audit, such as a trace. The runner uploads it before
  completing the audit, and neither side holds the whole file in memory.
- `POST /api/runner/complete` submits the audit ID, feature kind, duration, and an opaque success or generic error.
- `POST /api/runner/heartbeat` updates runner liveness. A runner that stops sending it is restarted.
- `POST /api/runner/shutdown` coordinates idle runner termination with the shared queue.

Runners do not access the database directly. All runner interaction goes through the API.

## RunnerManager Interface

The API exposes a `RunnerManager` service as a `Context.Tag` to control runner lifecycle.

- `ensureRunnerActive`: start a runner if none are active.
- `listActiveRunners`: return active runners and last heartbeat timestamps.
- `terminateRunner`: stop a runner (idle shutdown or manual control).
- `stopUnresponsiveRunner`: stop a runner that counts as running but no longer reports.

The interface must support both local process management and AWS EC2 lifecycle management.

### Local RunnerManager Implementation

Local process management is implemented using the `Command` API and a `CommandExecutor` layer (Node). This avoids `child_process` usage and keeps the implementation typed and effect-native.

- Spawn command (dev): `pnpm exec nx execute runner`.
- Keep a handle to the running process so we can detect exit and prevent duplicate spawns.
- Use the process handle to terminate the runner on idle timeout.

## Frontend Integration

The Angular app uses HTTP for submission and SSE for status updates.

- Schedule: HTTP `POST /api/audits/user-flow/schedule`.
- Progress: SSE `GET /api/audits/user-flow/:id/events`.
- Result: HTTP `GET /api/audits/user-flow/:id/result`.
- Canonical portal lifecycle/result page: `/audits/user-flow/:id`.
- Cron Audits: `/audits/cron` and `/audits/cron/:id`, from `libs/audit/core/feature-cron`.

## Failure Handling

- Slow or hanging audit: the runner stops it after 10 minutes and reports a failure.
- Result cannot be reported: the runner retries, then reports a failure instead, and continues with the queue.
- Runner crash, redeployment or lost connection: the API fails runs that are still `IN_PROGRESS` 15 minutes after they
  started. Runs are not retried automatically. Queued runs stay `SCHEDULED` for the next runner.
- Repeated failures of a Cron Audit: it pauses itself after the configured number of failed checks in a row.
- Duplicate results: `completeRun` should be idempotent for a run id.

## Observability

- Emit structured logs for schedule, claim, start, complete, failure.
- Track queue depth, average wait time, and runner idle time.
- Provide trace ids in SSE events.
- See `docs/observability-backend.md` for the backend tracing plan and local setup.

## Security

- Runner endpoints must be authenticated with a shared secret or mTLS.
- API endpoints should validate audit schemas and enforce rate limits.

## Implementation Plan

Phase 1 focuses on stability and local-first flow. Phase 2 introduces EC2 lifecycle and multi-runner operation.

### Phase 1

- Keep `apps/api` and `apps/runner` as thin application shells.
- Implement SSE progress in the user-flow runtime from the core DB-backed lifecycle.
- Keep `RunnerManager` as a `Context.Tag` interface with local and AWS-backed implementations.
- Use `libs/audit/core/runner` to pull audits and report results through the API.
- Select the installed executor in `apps/runner` with exhaustive Effect matching.
- Keep global queue semantics in `libs/audit/core/persistence` and Lighthouse result persistence in
  `libs/audit/user-flow/persistence`.

### Phase 2

- Add `RunnerManager` with AWS EC2 lifecycle support.
- Add idle-timeout shutdown.
- Support multiple runners and concurrent claims.

## Decisions

- This is the primary design doc for the User Flow Audit feature; additional docs may be created for deep dives.
- Orchestration is pull-based with a `RunnerManager`. No Effect Cluster or Effect Workflow for now.
- All runner access goes through API endpoints. No direct DB access.
- Idle timeout is 1 minute.
- The system must support multiple runners and still work with a single runner.
- Each runner processes one audit at a time.
- Local runner spawn uses `Command` + `CommandExecutor` and starts `pnpm exec nx execute runner`.
- Runner endpoints require authentication with a shared secret (or mTLS in production).
- SSE is the only client progress channel.
