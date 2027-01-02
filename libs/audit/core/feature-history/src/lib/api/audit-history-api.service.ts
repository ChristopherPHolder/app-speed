import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { AuditHistoryPage, DEFAULT_AUDIT_RUN_FILTER, ListAuditHistoryParams } from './audit-history.models';

@Injectable({ providedIn: 'root' })
export class AuditHistoryApiService {
  private readonly http = inject(HttpClient);
  listHistory(endpoint: string, params: ListAuditHistoryParams = {}): Observable<AuditHistoryPage> {
    const limit = params.limit ?? 25;
    let queryParams = new HttpParams().set('limit', `${limit}`);

    if (params.cursor) {
      queryParams = queryParams.set('cursor', params.cursor);
    }

    if (params.status && params.status.length > 0 && params.status.length < DEFAULT_AUDIT_RUN_FILTER.length) {
      queryParams = queryParams.set('status', params.status.join(','));
    }

    if (params.search?.trim()) queryParams = queryParams.set('search', params.search.trim());
    if (params.outcome) queryParams = queryParams.set('outcome', params.outcome);
    if (params.measurementType) queryParams = queryParams.set('measurementType', params.measurementType);
    if (params.includeCronAudits) queryParams = queryParams.set('cron', 'include');

    return this.http.get<AuditHistoryPage>(endpoint, { params: queryParams });
  }
}
