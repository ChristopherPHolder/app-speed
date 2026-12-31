import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiGroup, HttpApiSchema } from 'effect/http-api';
import { Schema } from 'effect';

import { UserFlowAuditDefinitionSchema } from '@app-speed/audit/user-flow/domain';
import {
  AuditId,
  AuditNotFoundError,
  AuditRunStatusSchema,
  historyEndpoint,
  reportByIdEndpoint,
  resultByIdEndpoint,
  watchByIdEndpoint,
} from '@app-speed/audit/core/api-contract';

export { AuditId };

export const findUserFlowAuditByIdEndpoint = HttpApiEndpoint.get('findUserFlowAuditById', '/:id', {
  params: { id: AuditId },
  success: Schema.Struct({
    status: AuditRunStatusSchema,
    audit: UserFlowAuditDefinitionSchema,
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
  .add(watchByIdEndpoint)
  .add(resultByIdEndpoint)
  .add(reportByIdEndpoint)
  .add(traceByFileEndpoint)
  .add(historyEndpoint)
  .prefix('/audits/user-flow') {}

export class UserFlowApi extends HttpApi.make('api').add(UserFlowAuditApiGroup).prefix('/api') {}
