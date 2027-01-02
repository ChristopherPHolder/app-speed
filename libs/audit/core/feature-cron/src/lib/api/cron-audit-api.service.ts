import { HttpClient, HttpErrorResponse, httpResource, type HttpResourceRef } from '@angular/common/http';
import { inject, Injectable, linkedSignal } from '@angular/core';
import type {
  CreateCronAuditSchema,
  CronAuditDetailSchema,
  CronAuditSchema,
  CronChecksPageSchema,
  CronCheckSchema,
  CronSeriesSchema,
  UpdateCronAuditSchema,
} from '@app-speed/audit/core/api-contract';

export type CronAudit = typeof CronAuditSchema.Type;
export type CronAuditDetail = typeof CronAuditDetailSchema.Type;
export type CronCheck = typeof CronCheckSchema.Type;
export type CronChecksPage = typeof CronChecksPageSchema.Type;
export type CronSeries = typeof CronSeriesSchema.Type;
export type CronSeriesPoint = CronSeries['points'][number];
export type CronTrend = CronSeries['trends'][number];

/** The link to the report of a run. Each installed kind of audit has its own pages. */
export type CronAuditRoute = (run: { readonly kind: string; readonly auditId: string }) => ReadonlyArray<string>;

const ROOT = '/api/audits/cron';
const one = (id: string) => `${ROOT}/${encodeURIComponent(id)}`;

/** What the server says about a request it refused, which is written for people, or `fallback`. */
export const problemOf = (error: unknown, fallback: string): string => {
  const body: unknown = error instanceof HttpErrorResponse ? error.error : null;
  return typeof body === 'object' && body !== null && 'message' in body && typeof body.message === 'string'
    ? body.message
    : fallback;
};

// Resources cancel a request that is no longer needed. Call these in an injection context.
export const cronAuditsResource = (enabled: () => boolean = () => true) =>
  httpResource<ReadonlyArray<CronAudit>>(() => (enabled() ? ROOT : undefined));
export const cronAuditResource = (id: () => string) => httpResource<CronAuditDetail>(() => one(id()));
export const cronSeriesResource = (query: () => { id: string; step: number; days: number } | undefined) =>
  httpResource<CronSeries>(() => {
    const current = query();
    return current && { url: `${one(current.id)}/series`, params: { step: current.step, days: current.days } };
  });

/** The latest value of a resource. It stays while the next one loads, so that nothing flashes. */
export const latestOf = <T>(resource: HttpResourceRef<T | undefined>) =>
  linkedSignal<T | undefined, T | undefined>({
    source: () => (resource.hasValue() ? resource.value() : undefined),
    computation: (value, previous) => value ?? previous?.value,
  }).asReadonly();

@Injectable({ providedIn: 'root' })
export class CronAuditApiService {
  private readonly http = inject(HttpClient);

  create(request: typeof CreateCronAuditSchema.Encoded) {
    return this.http.post<{ cronAuditId: string }>(ROOT, request);
  }

  update(id: string, request: typeof UpdateCronAuditSchema.Encoded) {
    return this.http.patch<null>(one(id), request);
  }

  pause(id: string) {
    return this.http.post<null>(`${one(id)}/pause`, null);
  }

  resume(id: string) {
    return this.http.post<null>(`${one(id)}/resume`, null);
  }

  delete(id: string) {
    return this.http.delete<null>(one(id));
  }

  listChecks(id: string, cursor: string | null) {
    return this.http.get<CronChecksPage>(`${one(id)}/checks`, { params: cursor ? { cursor } : {} });
  }
}
