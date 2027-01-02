import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiGroup, HttpApiSchema } from 'effect/http-api';
import { Schema } from 'effect';

import { StoredUserFlowAuditDefinitionSchema, UserFlowAuditDefinitionSchema } from '@app-speed/audit/user-flow/domain';
import {
  AuditId,
  AuditNotFoundError,
  AuditRunStatusSchema,
  historyEndpoint,
  reportByIdEndpoint,
  resultByIdEndpoint,
  shareByIdEndpoint,
  unshareByIdEndpoint,
  watchByIdEndpoint,
} from '@app-speed/audit/core/api-contract';

export { AuditId };

export const findUserFlowAuditByIdEndpoint = HttpApiEndpoint.get('findUserFlowAuditById', '/:id', {
  params: { id: AuditId },
  success: Schema.Struct({
    status: AuditRunStatusSchema,
    audit: StoredUserFlowAuditDefinitionSchema,
    auditQueuePosition: Schema.Number,
    /** Token of the audit's share link, or `null` while it is not shared. */
    shareToken: Schema.NullOr(Schema.String),
    /** Whether the caller may create and end that link. Always `false` for public audits, which need none. */
    canShare: Schema.Boolean,
  }),
  error: [HttpApiError.BadRequestNoContent, HttpApiError.ForbiddenNoContent, AuditNotFoundError],
});

/** What someone with a share link sees besides the results. Steps are left out: they can hold values that were typed. */
export const summaryByIdEndpoint = HttpApiEndpoint.get('summaryById', '/:id/summary', {
  params: { id: AuditId },
  success: Schema.Struct({
    status: AuditRunStatusSchema,
    title: UserFlowAuditDefinitionSchema.fields.title,
    device: UserFlowAuditDefinitionSchema.fields.device,
    auditQueuePosition: Schema.Number,
  }),
  error: [HttpApiError.BadRequestNoContent, HttpApiError.ForbiddenNoContent, AuditNotFoundError],
});

export const scheduleUserFlowAuditEndpoint = HttpApiEndpoint.post('scheduleUserFlowAudit', '/schedule', {
  payload: UserFlowAuditDefinitionSchema,
  success: Schema.Struct({
    auditId: Schema.String,
    auditQueuePosition: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  }),
  error: [HttpApiError.BadRequestNoContent, HttpApiError.ForbiddenNoContent],
});

export const traceByFileEndpoint = HttpApiEndpoint.get('traceByFile', '/:id/traces/:file', {
  params: { id: AuditId, file: Schema.String.check(Schema.isUUID()) },
  success: HttpApiSchema.StreamUint8Array({ contentType: 'application/gzip' }),
  error: [
    HttpApiError.BadRequestNoContent,
    HttpApiError.ForbiddenNoContent,
    HttpApiError.NotFoundNoContent,
    AuditNotFoundError,
  ],
});

export class UserFlowAuditApiGroup extends HttpApiGroup.make('userFlowAudit')
  .add(scheduleUserFlowAuditEndpoint)
  .add(findUserFlowAuditByIdEndpoint)
  .add(summaryByIdEndpoint)
  .add(shareByIdEndpoint)
  .add(unshareByIdEndpoint)
  .add(watchByIdEndpoint)
  .add(resultByIdEndpoint)
  .add(reportByIdEndpoint)
  .add(traceByFileEndpoint)
  .add(historyEndpoint)
  .prefix('/audits/user-flow') {}

export class UserFlowApi extends HttpApi.make('api').add(UserFlowAuditApiGroup).prefix('/api') {}
