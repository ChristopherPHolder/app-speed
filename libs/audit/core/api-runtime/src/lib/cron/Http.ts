import { HttpApiBuilder } from 'effect/http-api';
import { Effect } from 'effect';
import { CoreApi } from '@app-speed/audit/core/api-contract';

import { auditRequestAccess } from '../audit/scope.js';
import {
  createCronAudit,
  deleteCronAudit,
  getCronAudit,
  getCronAuditSeries,
  listCronAuditChecks,
  listCronAudits,
  pauseCronAudit,
  resumeCronAudit,
  updateCronAudit,
} from './cron-audits.js';

export const CronAuditGroupLive = HttpApiBuilder.group(CoreApi, 'cronAudit', (handlers) =>
  handlers
    .handle('listCronAudits', () => Effect.flatMap(auditRequestAccess(), listCronAudits))
    .handle('createCronAudit', ({ payload: { auditId, ...settings } }) =>
      Effect.flatMap(auditRequestAccess(), (access) =>
        createCronAudit(access, {
          auditId,
          settings,
          origin: { source: 'portal', accountId: access?.accountId ?? null },
        }),
      ),
    )
    .handle('getCronAudit', ({ params }) =>
      Effect.flatMap(auditRequestAccess(), (access) => getCronAudit(access, params.id)),
    )
    .handle('updateCronAudit', ({ params, payload }) =>
      Effect.flatMap(auditRequestAccess(), (access) => updateCronAudit(access, params.id, payload)),
    )
    .handle('deleteCronAudit', ({ params }) =>
      Effect.flatMap(auditRequestAccess(), (access) => deleteCronAudit(access, params.id)),
    )
    .handle('pauseCronAudit', ({ params }) =>
      Effect.flatMap(auditRequestAccess(), (access) => pauseCronAudit(access, params.id)),
    )
    .handle('resumeCronAudit', ({ params }) =>
      Effect.flatMap(auditRequestAccess(), (access) => resumeCronAudit(access, params.id)),
    )
    .handle('getCronAuditSeries', ({ params, query }) =>
      Effect.flatMap(auditRequestAccess(), (access) => getCronAuditSeries(access, params.id, query)),
    )
    .handle('listCronAuditChecks', ({ params, query }) =>
      Effect.flatMap(auditRequestAccess(), (access) => listCronAuditChecks(access, params.id, query.cursor)),
    ),
);
