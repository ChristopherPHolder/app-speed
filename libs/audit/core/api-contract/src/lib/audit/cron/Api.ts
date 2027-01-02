import { HttpApiEndpoint, HttpApiError, HttpApiGroup, HttpApiSchema } from 'effect/http-api';
import { Schema } from 'effect';

import {
  CRON_SERIES_DAYS,
  CreateCronAuditSchema,
  CronAuditDetailSchema,
  CronAuditId,
  CronAuditNotFound,
  CronAuditRejected,
  CronAuditSchema,
  CronAuditUnavailable,
  CronChecksPageSchema,
  CronSeriesSchema,
  UpdateCronAuditSchema,
} from './Cron';

const error = [HttpApiError.ForbiddenNoContent, CronAuditNotFound, CronAuditRejected, CronAuditUnavailable] as const;
const params = { id: CronAuditId };

/** Cron Audits always belong to a project, so every request needs the project and session headers. */
export class CronAuditApiGroup extends HttpApiGroup.make('cronAudit')
  .add(
    HttpApiEndpoint.get('listCronAudits', '/', { success: Schema.Array(CronAuditSchema), error }),
    HttpApiEndpoint.post('createCronAudit', '/', {
      payload: CreateCronAuditSchema,
      success: Schema.Struct({ cronAuditId: CronAuditId }),
      error,
    }),
    HttpApiEndpoint.get('getCronAudit', '/:id', { params, success: CronAuditDetailSchema, error }),
    HttpApiEndpoint.patch('updateCronAudit', '/:id', {
      params,
      payload: UpdateCronAuditSchema,
      success: HttpApiSchema.NoContent,
      error,
    }),
    HttpApiEndpoint.delete('deleteCronAudit', '/:id', { params, success: HttpApiSchema.NoContent, error }),
    HttpApiEndpoint.post('pauseCronAudit', '/:id/pause', { params, success: HttpApiSchema.NoContent, error }),
    HttpApiEndpoint.post('resumeCronAudit', '/:id/resume', { params, success: HttpApiSchema.NoContent, error }),
    HttpApiEndpoint.get('getCronAuditSeries', '/:id/series', {
      params,
      query: {
        step: Schema.optional(Schema.FiniteFromString),
        days: Schema.optional(Schema.FiniteFromString.pipe(Schema.decodeTo(Schema.Literals(CRON_SERIES_DAYS)))),
      },
      success: CronSeriesSchema,
      error,
    }),
    HttpApiEndpoint.get('listCronAuditChecks', '/:id/checks', {
      params,
      query: { cursor: Schema.optional(Schema.String) },
      success: CronChecksPageSchema,
      error,
    }),
  )
  .prefix('/audits/cron') {}
