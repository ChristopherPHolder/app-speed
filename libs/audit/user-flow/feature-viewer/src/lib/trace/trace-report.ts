import type { StatusOptions } from '@app-speed/ui/status-badge';

/** What the viewer shows of a trace. It is plain data, so a web worker can send it to the page. */
export type TraceReport = {
  /** Where the time axis ends. All times are milliseconds from its start. */
  readonly endMs: number;
  readonly metrics: ReadonlyArray<TraceMetric>;
  readonly markers: ReadonlyArray<TraceMarker>;
  /** Every change of the page that was recorded, in order. */
  readonly screenshots: ReadonlyArray<TraceScreenshot>;
  readonly requests: ReadonlyArray<TraceRequest>;
  /** Main-thread time in equal slices of the time axis. */
  readonly activity: ReadonlyArray<ActivitySlice>;
  /** Every bar of the flame chart, in the order in which the work started. */
  readonly frames: ReadonlyArray<TraceFrame>;
  readonly longestTasks: ReadonlyArray<TraceTask>;
};

export type TraceMetric = {
  readonly name: 'First byte' | 'FCP' | 'LCP' | 'CLS' | 'INP' | 'Load';
  /** Milliseconds, or a score for CLS. */
  readonly value: number;
  readonly status?: StatusOptions;
};

export type TraceMarker = { readonly label: string; readonly at: number };
export type TraceScreenshot = { readonly at: number; readonly src: string };

export const RESOURCE_TYPES = ['html', 'script', 'style', 'image', 'font', 'other'] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];

export type TraceRequest = {
  readonly url: string;
  readonly type: ResourceType;
  readonly start: number;
  /** The connection was ready and the request was sent. */
  readonly sent: number;
  /** The first byte of the response arrived. */
  readonly firstByte: number;
  readonly end: number;
  readonly dns: number;
  /** Includes `tls`. */
  readonly connect: number;
  readonly tls: number;
  readonly bytes: number;
  /** Undefined without a response. */
  readonly status?: number;
  readonly protocol: string;
  readonly priority: string;
  readonly renderBlocking: boolean;
  readonly failed: boolean;
  readonly cached: boolean;
};

/** The groups of the DevTools Performance panel. */
export const WORK_TYPES = ['scripting', 'rendering', 'painting', 'loading', 'system'] as const;
export type WorkType = (typeof WORK_TYPES)[number];

export type ActivitySlice = Readonly<Record<WorkType, number>>;

export type TraceFrame = {
  readonly name: string;
  readonly type: WorkType;
  readonly start: number;
  readonly duration: number;
  /** Time not spent in the frames below. */
  readonly self: number;
  readonly depth: number;
  readonly url?: string;
  readonly line?: number;
};

export type TraceTask = {
  readonly type: WorkType;
  readonly start: number;
  readonly duration: number;
  /** The script that took most of the time, if scripts did. */
  readonly url?: string;
};
