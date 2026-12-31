import type { TraceReport } from './trace-report';

/** What the worker answers when it receives a gzipped trace. */
export type TraceMessage =
  | { readonly type: 'report'; readonly report: TraceReport }
  | { readonly type: 'too-large' }
  | { readonly type: 'failed'; readonly message: string };
