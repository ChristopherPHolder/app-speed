import { Handlers, Processor, Styles, type Types } from '@paulirish/trace_engine';
import type { StatusOptions } from '@app-speed/ui/status-badge';

import {
  type ActivitySlice,
  type ResourceType,
  type TraceFrame,
  type TraceMarker,
  type TraceMetric,
  type TraceReport,
  type TraceRequest,
  type TraceScreenshot,
  type TraceTask,
  WORK_TYPES,
  type WorkType,
} from './trace-report';

type EngineData = Handlers.Types.HandlerData;
type Navigation = Types.Events.NavigationStart;
type FrameNode = Handlers.ModelHandlers.Renderer.RendererThread['tree'] extends infer Tree | undefined
  ? Tree extends { roots: Set<infer Node> }
    ? Node
    : never
  : never;

const ACTIVITY_SLICES = 150;
const SCREENSHOTS = 9;
const LONGEST_TASKS = 5;
/** Shorter work is too small to see and would multiply the number of bars. */
const SHORTEST_FRAME_MS = 0.05;
/** The axis ends with the last thing worth seeing, because a recording can go on while nothing happens. */
const SHORTEST_CLOSING_WORK_MS = 1;
const AXIS_PADDING = 1.02;

/** Turns the events of a Chrome trace into the report of the viewer. */
export const analyzeTrace = async (events: ReadonlyArray<unknown>): Promise<TraceReport> => {
  const data = await readTrace(events as Types.Events.Event[]);
  const navigation = data.Meta.mainFrameNavigations.find(({ args }) =>
    /^https?:/.test(args.data?.documentLoaderURL ?? ''),
  );
  const origin = timeOrigin(data, navigation);
  const at = (time: number) => (time - origin) / 1000;

  const recordedMs = at(data.Meta.traceBounds.max);
  const requests = readRequests(data, at);
  const frames = readFrames(data, at);
  const { metrics, markers } = readMetrics(data, navigation, at);
  const lastEventMs = Math.max(
    0,
    ...markers.map((marker) => marker.at),
    requests.reduce((last, request) => Math.max(last, request.end), 0),
    frames.reduce(
      (last, { start, duration }) => (duration >= SHORTEST_CLOSING_WORK_MS ? Math.max(last, start + duration) : last),
      0,
    ),
  );
  const endMs = lastEventMs > 0 ? Math.min(lastEventMs * AXIS_PADDING, recordedMs) : recordedMs;
  const visibleFrames = frames.filter(({ start }) => start < endMs);

  return {
    endMs,
    metrics,
    markers,
    screenshots: readScreenshots(data, at, endMs),
    requests,
    activity: summarizeActivity(visibleFrames, endMs),
    frames: visibleFrames,
    longestTasks: findLongestTasks(visibleFrames),
  };
};

/** Runs only the parts of the engine that the report needs. */
const readTrace = async (events: Types.Events.Event[]): Promise<EngineData> => {
  const { Meta, Samples, NetworkRequests, Renderer, Screenshots, PageLoadMetrics, LayoutShifts, UserInteractions } =
    Handlers.ModelHandlers;
  const processor = new Processor.TraceProcessor({
    Meta,
    Samples,
    NetworkRequests,
    Renderer,
    Screenshots,
    PageLoadMetrics,
    LayoutShifts,
    UserInteractions,
  });
  await processor.parse(events, { isCPUProfile: false, isFreshRecording: false, metadata: {}, showAllEvents: false });
  if (!processor.data || !Number.isFinite(processor.data.Meta.traceBounds.min)) {
    throw new Error('The trace has no events');
  }
  return processor.data;
};

/** Time starts with the page load, unless something happened before it. */
const timeOrigin = ({ Meta, NetworkRequests, UserInteractions }: EngineData, navigation: Navigation | undefined) => {
  if (!navigation) return Meta.traceBounds.min;
  const isEarlier = ({ ts }: Types.Events.Event) => ts < navigation.ts;
  const hasEarlierEvents =
    UserInteractions.interactionEvents.some(isEarlier) ||
    NetworkRequests.byTime.some((request) => isEarlier(request) && !isDocumentOf(navigation, request));
  return hasEarlierEvents ? Meta.traceBounds.min : navigation.ts;
};

const isDocumentOf = (navigation: Navigation, request: Types.Events.SyntheticNetworkRequest) =>
  request.args.data.requestId === navigation.args.data?.navigationId;

const readMetrics = (
  { Meta, NetworkRequests, PageLoadMetrics, LayoutShifts, UserInteractions }: EngineData,
  navigation: Navigation | undefined,
  at: (time: number) => number,
): { metrics: TraceMetric[]; markers: TraceMarker[] } => {
  const metrics: TraceMetric[] = [];
  const markers: TraceMarker[] = [];

  if (navigation) {
    const scores = PageLoadMetrics.metricScoresByFrameId.get(Meta.mainFrameId)?.get(navigation);
    const document = NetworkRequests.byTime.find((request) => isDocumentOf(navigation, request));
    if (document?.args.data.hasResponse) {
      const value = (document.args.data.syntheticData.downloadStart - navigation.ts) / 1000;
      metrics.push({ name: 'First byte', value, status: rate(value, 800, 1800) });
    }
    for (const [name, key, good, poor] of [
      ['FCP', 'FCP', 1800, 3000],
      ['LCP', 'LCP', 2500, 4000],
      ['Load', 'L'],
    ] as const) {
      const timing = scores?.get(key as Handlers.ModelHandlers.PageLoadMetrics.MetricName)?.timing;
      if (timing === undefined) continue;
      const value = timing / 1000;
      metrics.push({ name, value, ...(good ? { status: rate(value, good, poor) } : {}) });
      markers.push({ label: name, at: at(navigation.ts + timing) });
    }
  }

  const slowestInteraction = UserInteractions.longestInteractionEvent;
  if (slowestInteraction) {
    const value = slowestInteraction.dur / 1000;
    metrics.push({ name: 'INP', value, status: rate(value, 200, 500) });
  }
  const layoutShift = LayoutShifts.sessionMaxScore;
  metrics.push({ name: 'CLS', value: layoutShift, status: rate(layoutShift, 0.1, 0.25) });
  return { metrics, markers };
};

/** The Core Web Vitals thresholds. */
const rate = (value: number, good: number, poor: number): StatusOptions =>
  value <= good ? 'pass' : value <= poor ? 'warn' : 'alert';

const RESOURCE_TYPE: Partial<Record<string, ResourceType>> = {
  Document: 'html',
  Script: 'script',
  Stylesheet: 'style',
  Image: 'image',
  Font: 'font',
};

/** The names DevTools uses. */
const PRIORITY: Record<string, string> = { VeryHigh: 'Highest', VeryLow: 'Lowest' };

const readRequests = ({ NetworkRequests }: EngineData, at: (time: number) => number): TraceRequest[] =>
  NetworkRequests.byTime
    .filter(({ args }) => /^https?:/.test(args.data.url))
    .map(({ ts, dur, args: { data } }) => {
      const timing = data.syntheticData;
      const start = Math.max(0, at(ts));
      const end = Math.max(start, at(ts + dur));
      const within = (time: number) => Math.min(end, Math.max(start, at(time)));
      const sent = within(timing.sendStartTime);
      return {
        url: data.url,
        type: RESOURCE_TYPE[data.resourceType] ?? 'other',
        start,
        sent,
        firstByte: Math.max(sent, within(timing.downloadStart)),
        end,
        dns: timing.dnsLookup / 1000,
        connect: timing.initialConnection / 1000,
        tls: timing.ssl / 1000,
        bytes: data.encodedDataLength,
        ...(data.statusCode ? { status: data.statusCode } : {}),
        protocol: data.protocol,
        priority: PRIORITY[data.priority] ?? data.priority,
        renderBlocking: data.renderBlocking === 'blocking' || data.renderBlocking === 'in_body_parser_blocking',
        failed: data.failed || data.statusCode >= 400,
        cached: timing.isDiskCached || timing.isMemoryCached,
      };
    });

const readScreenshots = ({ Screenshots }: EngineData, at: (time: number) => number, endMs: number) => {
  const shots = [
    ...(Screenshots.legacySyntheticScreenshots ?? []).map(({ ts, args }) => ({ at: at(ts), src: args.dataUri })),
    ...(Screenshots.screenshots ?? []).map(({ ts, args }) => ({
      at: at(ts),
      src: `data:image/jpeg;base64,${args.snapshot}`,
    })),
  ].sort((a, b) => a.at - b.at);
  // Each picture shows the page as it was at the end of its part of the axis.
  return Array.from({ length: SCREENSHOTS }, (_, index) => ((index + 1) * endMs) / SCREENSHOTS).flatMap(
    (time): TraceScreenshot[] => {
      const shot = shots.filter((candidate) => candidate.at <= time).at(-1) ?? shots[0];
      return shot ? [{ at: time, src: shot.src }] : [];
    },
  );
};

type Work = Pick<TraceFrame, 'name' | 'type' | 'url' | 'line'>;

/** Names and groups work as the DevTools Performance panel does, and leaves out what it hides. */
const describeWork = (event: Types.Events.Event, depth: number): Work | undefined => {
  if ('callFrame' in event) {
    const { functionName, url, lineNumber } = (event as Types.Events.SyntheticProfileCall).callFrame;
    return { name: functionName || '(anonymous)', type: 'scripting', ...source(url, lineNumber + 1) };
  }
  const style = Styles.getEventStyle(event.name as Types.Events.Name);
  if (!style || style.hidden || (event.name === 'RunTask' && depth > 0)) return undefined;
  // Outside of DevTools the engine does not translate titles and returns their English text in an object.
  const title = (style.title as unknown as { i18nId: string }).i18nId;
  const data = (event.args as { data?: { url?: string; type?: string } } | undefined)?.data;
  return {
    name: event.name === 'EventDispatch' && data?.type ? `${title}: ${data.type}` : title,
    type: WORK_TYPE[style.category.name] ?? 'system',
    ...source(data?.url),
  };
};

const WORK_TYPE: Partial<Record<string, WorkType>> = {
  scripting: 'scripting',
  messaging: 'scripting',
  rendering: 'rendering',
  painting: 'painting',
  gpu: 'painting',
  loading: 'loading',
};

const source = (url: string | undefined, line?: number) =>
  url && /^https?:/.test(url) ? { url, ...(line ? { line } : {}) } : {};

/** The work on the main thread of the page. A page that moves to another site also moves to another process. */
const readFrames = ({ Meta, Renderer }: EngineData, at: (time: number) => number): TraceFrame[] => {
  const frames: TraceFrame[] = [];
  for (const [pid, visits] of Meta.rendererProcessesByFrame.get(Meta.mainFrameId) ?? []) {
    const threads = Renderer.processes.get(pid)?.threads.values() ?? [];
    for (const { name, tree } of threads) {
      if (name !== 'CrRendererMain' || !tree) continue;
      for (const root of tree.roots) {
        const { ts } = root.entry;
        if (visits.some(({ window }) => ts >= window.min && ts <= window.max)) collectFrames(root, 0, at, frames);
      }
    }
  }
  return frames.sort((a, b) => a.start - b.start || a.depth - b.depth);
};

/** Adds the frames of a node and returns how much of its time they cover. */
const collectFrames = (node: FrameNode, depth: number, at: (time: number) => number, frames: TraceFrame[]): number => {
  const { ts, dur = 0 } = node.entry as Types.Events.Complete;
  const start = Math.max(0, at(ts));
  const duration = at(ts + dur) - start;
  const work = duration >= SHORTEST_FRAME_MS ? describeWork(node.entry, depth) : undefined;
  const index = work ? frames.push({ ...work, start, duration, self: duration, depth }) - 1 : -1;

  let covered = 0;
  for (const child of node.children) covered += collectFrames(child, work ? depth + 1 : depth, at, frames);
  if (index < 0) return covered;
  frames[index] = { ...frames[index], self: Math.max(0, duration - covered) };
  return duration;
};

/** Splits the axis into slices and adds up what the main thread worked on, which is its innermost frame. */
const summarizeActivity = (frames: ReadonlyArray<TraceFrame>, endMs: number): ActivitySlice[] => {
  const slices = Array.from({ length: ACTIVITY_SLICES }, () => ({
    scripting: 0,
    rendering: 0,
    painting: 0,
    loading: 0,
    system: 0,
  }));
  const sliceMs = endMs / ACTIVITY_SLICES;
  const add = (type: WorkType, from: number, to: number) => {
    for (let index = Math.floor(from / sliceMs); index < ACTIVITY_SLICES && index * sliceMs < to; index++) {
      slices[index][type] += Math.max(0, Math.min(to, (index + 1) * sliceMs) - Math.max(from, index * sliceMs));
    }
  };

  const open: TraceFrame[] = [];
  let time = 0;
  const closeUntil = (until: number) => {
    for (let frame = open.at(-1); frame && frame.start + frame.duration <= until; frame = open.at(-1)) {
      const end = frame.start + frame.duration;
      add(frame.type, time, end);
      time = Math.max(time, end);
      open.pop();
    }
  };
  for (const frame of frames) {
    closeUntil(frame.start);
    const parent = open.at(-1);
    if (parent) add(parent.type, time, frame.start);
    time = Math.max(time, frame.start);
    open.push(frame);
  }
  closeUntil(Infinity);
  return slices;
};

const findLongestTasks = (frames: ReadonlyArray<TraceFrame>): TraceTask[] =>
  frames
    .flatMap((frame, index) => (frame.depth === 0 ? [{ frame, index }] : []))
    .sort((a, b) => b.frame.duration - a.frame.duration)
    .slice(0, LONGEST_TASKS)
    .map(({ frame: { type, start, duration }, index }) => {
      const typeTotals = new Map<WorkType, number>(WORK_TYPES.map((workType) => [workType, 0]));
      const scriptTotals = new Map<string, number>();
      for (let child = index; child === index || frames[child]?.depth > 0; child++) {
        const { type: childType, self, url } = frames[child];
        typeTotals.set(childType, (typeTotals.get(childType) ?? 0) + self);
        if (childType === 'scripting' && url) scriptTotals.set(url, (scriptTotals.get(url) ?? 0) + self);
      }
      const mainType = largest(typeTotals) ?? type;
      const url = mainType === 'scripting' ? largest(scriptTotals) : undefined;
      return { type: mainType, start, duration, ...(url ? { url } : {}) };
    });

const largest = <Key>(totals: ReadonlyMap<Key, number>): Key | undefined =>
  [...totals].reduce<readonly [Key, number] | undefined>(
    (top, entry) => (entry[1] > (top?.[1] ?? 0) ? entry : top),
    undefined,
  )?.[0];
