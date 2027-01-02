import { HttpApi } from 'effect/http-api';

import { AuditApiGroup } from './audit/Api';
import { CronAuditApiGroup } from './audit/cron/Api';
import { HealthApiGroup } from './health/Api';
import { RunnerApiGroup } from './runner/Api';

export class CoreApi extends HttpApi.make('api')
  .add(HealthApiGroup)
  .add(AuditApiGroup)
  .add(CronAuditApiGroup)
  .add(RunnerApiGroup)
  .prefix('/api') {}
