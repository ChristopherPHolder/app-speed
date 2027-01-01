import { timingSafeEqual } from 'node:crypto';
import { Effect, Schema } from 'effect';
import { HttpServerRequest } from 'effect/http';
import { HttpApiError } from 'effect/http-api';
import { SHARE_TOKEN_HEADER } from '@app-speed/audit/core/api-contract';
import type { AuditRunRecord } from '@app-speed/audit/core/persistence';
import { Identity } from '@app-speed/platform/identity';
import { WorkspaceStore } from '@app-speed/workspace/api-runtime';
import { WorkspaceRole } from '@app-speed/workspace/domain';

const isProjectId = Schema.is(Schema.String.check(Schema.isUUID()));

/**
 * Resolves whether `accountId` may use `projectId`: current workspace membership plus either the admin role or an
 * explicit project grant. Returns the project and the account's role, or `null` when access is denied, the project is unknown or the ID is malformed.
 */
export const authorizedAuditProject = Effect.fn('authorizedAuditProject')(function* (
  accountId: string,
  projectId: string,
) {
  if (!isProjectId(projectId)) return null;
  const store = yield* WorkspaceStore;
  const rows = yield* store.transaction((sql) =>
    sql(
      Schema.Struct({ id: Schema.String, role: WorkspaceRole }),
      `SELECT p.id,m.role FROM projects p JOIN workspace_members m ON m.workspace_id=p.workspace_id
     WHERE p.id=$1 AND m.account_id=$2 AND (m.role='admin' OR EXISTS
       (SELECT 1 FROM project_members pm WHERE pm.project_id=p.id AND pm.account_id=m.account_id))`,
      [projectId, accountId],
    ),
  );
  return rows[0] ?? null;
});

/** An account that uses a project, after its access was checked. */
export interface AuditAccess {
  readonly projectId: string;
  readonly accountId: string;
  readonly role: typeof WorkspaceRole.Type;
}

/**
 * Whether the caller may create and end the share link of `run`, a run in the scope of `access`: workspace admins and
 * whoever created the audit do. Public audits (`null`) are open to everyone and have no link of their own.
 */
export const canManageShareLink = (run: Pick<AuditRunRecord, 'createdBy'>, access: AuditAccess | null) =>
  access !== null && (access.role === 'admin' || run.createdBy === access.accountId);

/**
 * The project of a request and the account that uses it, or `null` for Public View. A project selection is only a
 * filter: membership and explicit project grants are checked afresh.
 */
export const auditRequestAccess = Effect.fn('audit.authorizeProject')(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const projectId = request.headers['x-project-id'];
  if (projectId === undefined) return null;
  if (!isProjectId(projectId)) return yield* new HttpApiError.Forbidden();
  const identity = yield* Identity;
  const account = yield* identity
    .authenticate(request.headers['authorization'])
    .pipe(Effect.mapError(() => new HttpApiError.Forbidden()));
  const project = yield* authorizedAuditProject(account.id, projectId).pipe(
    Effect.mapError(() => new HttpApiError.Forbidden()),
  );
  if (!project) return yield* new HttpApiError.Forbidden();
  return { projectId: project.id, accountId: account.id, role: project.role } satisfies AuditAccess;
});

export const auditRequestProject = () => Effect.map(auditRequestAccess(), (access) => access?.projectId ?? null);

export const auditRequestShareToken = Effect.fn('audit.shareToken')(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  return request.headers[SHARE_TOKEN_HEADER];
});

const isSameToken = (left: string, right: string) => {
  const [a, b] = [Buffer.from(left), Buffer.from(right)];
  return a.length === b.length && timingSafeEqual(a, b);
};

/**
 * Whether `token` is the current share link of `run`. Runs outlive their project so that they never become public,
 * which also means that links must stop working when the project is deleted.
 */
export const isSharedWith = Effect.fn('audit.isSharedWith')(function* (
  run: Pick<AuditRunRecord, 'projectId' | 'shareToken'>,
  token: string,
) {
  const { projectId, shareToken } = run;
  if (shareToken === null || !isProjectId(projectId) || !isSameToken(shareToken, token)) return false;
  const store = yield* WorkspaceStore;
  const projects = yield* store
    .transaction((sql) => sql(Schema.Struct({ id: Schema.String }), 'SELECT id FROM projects WHERE id=$1', [projectId]))
    .pipe(Effect.mapError(() => new HttpApiError.BadRequest()));
  return projects.length > 0;
});
