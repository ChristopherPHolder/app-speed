import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';

import type { TraceMessage } from './trace-message';
import type { TraceReport } from './trace-report';

export class TraceTooLargeError extends Error {
  override readonly name = 'TraceTooLargeError';
}

/** Analyses traces in a web worker, so the page stays responsive. */
@Injectable({ providedIn: 'root' })
export class TraceAnalyzer {
  analyze(file: Blob): Observable<TraceReport> {
    return new Observable((subscriber) => {
      const worker = new Worker(new URL('./trace.worker', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<TraceMessage>) => {
        switch (data.type) {
          case 'report':
            subscriber.next(data.report);
            return subscriber.complete();
          case 'too-large':
            return subscriber.error(new TraceTooLargeError());
          case 'failed':
            return subscriber.error(new Error(data.message));
        }
      };
      // The worker did not load or ran out of memory.
      worker.onerror = ({ message }) => subscriber.error(new Error(message));
      worker.postMessage(file);
      return () => worker.terminate();
    });
  }
}
