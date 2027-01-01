import { HttpApiEndpoint, HttpApiError, HttpApiSchema } from 'effect/http-api';
import { Schema } from 'effect';

import { AuditId, AuditNotFoundError } from '../Audit';

/** Carries the token of a share link. It gives read access to the results of one audit, without an account. */
export const SHARE_TOKEN_HEADER = 'x-share-token';

const errors = [HttpApiError.BadRequestNoContent, HttpApiError.ForbiddenNoContent, AuditNotFoundError] as const;

export const shareByIdEndpoint = HttpApiEndpoint.put('shareById', '/:id/share', {
  params: { id: AuditId },
  success: Schema.Struct({ shareToken: Schema.String }),
  error: errors,
});

export const unshareByIdEndpoint = HttpApiEndpoint.delete('unshareById', '/:id/share', {
  params: { id: AuditId },
  success: HttpApiSchema.NoContent,
  error: errors,
});
