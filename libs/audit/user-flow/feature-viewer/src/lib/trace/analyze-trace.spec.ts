import { analyzeTrace } from './analyze-trace';

const PAGE = 'https://shop.example/';
const APP = `${PAGE}app.js`;
const FRAME = 'main-frame';
const PROCESS = 7;
const MAIN_THREAD = 1;

type Event = Record<string, unknown>;

/** Times are milliseconds from the start of the trace, which Chrome counts in microseconds from the boot. */
const microseconds = (ms: number) => 5_000_000 + ms * 1000;

const event = (name: string, ts: number, fields: Event = {}): Event => ({
  name,
  cat: 'devtools.timeline',
  ph: 'I',
  pid: PROCESS,
  tid: MAIN_THREAD,
  ts: microseconds(ts),
  args: {},
  ...fields,
});
const work = (name: string, ts: number, dur: number, data: Event = {}) =>
  event(name, ts, { ph: 'X', dur: dur * 1000, args: { data } });

const recording = (url: string): Event[] => [
  event('TracingStartedInBrowser', 0, {
    args: {
      data: {
        frames: [
          { frame: FRAME, name: '', processId: PROCESS, url, isOutermostMainFrame: true, isInPrimaryMainFrame: true },
        ],
      },
    },
  }),
  event('thread_name', 0, { ph: 'M', ts: 0, args: { name: 'CrRendererMain' } }),
];

const navigation = (ts: number) =>
  event('navigationStart', ts, {
    cat: 'blink.user_timing',
    ph: 'R',
    args: {
      frame: FRAME,
      data: {
        documentLoaderURL: PAGE,
        isLoadingMainFrame: true,
        isOutermostMainFrame: true,
        navigationId: 'load-1',
      },
    },
  });

const paint = (name: string, ts: number) =>
  event(name, ts, { cat: 'loading', args: { frame: FRAME, data: { navigationId: 'load-1' } } });

const request = (
  requestId: string,
  url: string,
  { start, sent, headers, end }: { start: number; sent: number; headers: number; end: number },
  { resourceType = 'Script', bytes = 1000, statusCode = 200 } = {},
): Event[] => {
  const data = { requestId, frame: FRAME, url };
  return [
    event('ResourceWillSendRequest', start, { args: { data } }),
    event('ResourceSendRequest', start, {
      args: { data: { ...data, requestMethod: 'GET', priority: 'VeryHigh', resourceType, renderBlocking: 'blocking' } },
    }),
    event('ResourceReceiveResponse', headers, {
      args: {
        data: {
          ...data,
          statusCode,
          mimeType: 'text/plain',
          protocol: 'h2',
          encodedDataLength: bytes,
          fromCache: false,
          fromServiceWorker: false,
          timing: {
            requestTime: microseconds(start) / 1e6,
            proxyStart: -1,
            proxyEnd: -1,
            dnsStart: 1,
            dnsEnd: 5,
            connectStart: 5,
            connectEnd: sent - start,
            sslStart: 8,
            sslEnd: sent - start,
            workerStart: -1,
            workerReady: -1,
            sendStart: sent - start,
            sendEnd: sent - start,
            pushStart: 0,
            pushEnd: 0,
            receiveHeadersStart: headers - start,
            receiveHeadersEnd: headers - start,
          },
        },
      },
    }),
    event('ResourceFinish', end, {
      args: { data: { requestId, didFail: false, encodedDataLength: bytes, decodedBodyLength: bytes } },
    }),
  ];
};

const screenshot = (at: number, snapshot: string): Event =>
  event('Screenshot', at, {
    cat: 'disabled-by-default-devtools.screenshot',
    ph: 'O',
    id: '1',
    args: { snapshot },
  });

const byTime = (events: Event[]) => events.sort((a, b) => (a['ts'] as number) - (b['ts'] as number));

describe('analyzeTrace', () => {
  const pageLoad = () =>
    byTime([
      ...recording(PAGE),
      navigation(100),
      ...request('load-1', PAGE, { start: 101, sent: 121, headers: 200, end: 220 }, { resourceType: 'Document' }),
      ...request('2', APP, { start: 230, sent: 250, headers: 300, end: 330 }, { bytes: 5000, statusCode: 404 }),
      screenshot(150, 'Zmlyc3Q='),
      screenshot(260, 'Zmlyc3Q='),
      screenshot(300, 'c2Vjb25k'),
      work('RunTask', 340, 80),
      work('EvaluateScript', 345, 60, { url: APP }),
      work('Layout', 350, 10),
      work('RunTask', 430, 6),
      work('Paint', 431, 4),
      paint('firstContentfulPaint', 440),
      // An idle end of the recording.
      work('RunTask', 5000, 0.2),
    ]);

  it('counts time from the page load and stops when nothing happens any more', async () => {
    const { endMs, metrics, markers, requests } = await analyzeTrace(pageLoad());
    expect(requests[0].start).toBeCloseTo(1);
    expect(markers).toEqual([{ label: 'FCP', at: 340 }]);
    expect(metrics).toEqual([
      { name: 'First byte', value: 100, status: 'pass' },
      { name: 'FCP', value: 340, status: 'pass' },
      { name: 'CLS', value: 0, status: 'pass' },
    ]);
    expect(endMs).toBeCloseTo(340 * 1.02);
  });

  it('splits a request into its phases', async () => {
    const { requests } = await analyzeTrace(pageLoad());
    expect(requests).toHaveLength(2);
    const [document, app] = requests;
    expect(document).toMatchObject({ type: 'html', failed: false, priority: 'Highest', renderBlocking: true });
    expect(app).toMatchObject({ url: APP, type: 'script', bytes: 5000, status: 404, failed: true, protocol: 'h2' });
    expect(app.sent).toBeCloseTo(150);
    expect(app.firstByte).toBeCloseTo(200);
    expect(app.end).toBeCloseTo(230);
    expect(app.dns).toBeCloseTo(4);
    expect(app.connect).toBeCloseTo(15);
    expect(app.tls).toBeCloseTo(12);
  });

  it('nests main-thread work and finds the script behind a long task', async () => {
    const { frames, longestTasks } = await analyzeTrace(pageLoad());
    expect(frames.map(({ name, type, depth, self }) => [name, type, depth, Math.round(self)])).toEqual([
      ['Task', 'system', 0, 20],
      ['Evaluate script', 'scripting', 1, 50],
      ['Layout', 'rendering', 2, 10],
      ['Task', 'system', 0, 2],
      ['Paint', 'painting', 1, 4],
    ]);
    expect(longestTasks).toEqual([
      { type: 'scripting', start: 240, duration: 80, url: APP },
      { type: 'painting', start: 330, duration: 6 },
    ]);
  });

  it('adds up the activity by what ran innermost', async () => {
    const { activity } = await analyzeTrace(pageLoad());
    const total = (type: 'scripting' | 'rendering' | 'painting' | 'system') =>
      activity.reduce((sum, slice) => sum + slice[type], 0);
    expect(total('scripting')).toBeCloseTo(50);
    expect(total('rendering')).toBeCloseTo(10);
    expect(total('painting')).toBeCloseTo(4);
    expect(total('system')).toBeCloseTo(22);
  });

  it('keeps every screenshot that shows a change', async () => {
    const { screenshots } = await analyzeTrace(pageLoad());
    expect(screenshots.map(({ at, src }) => [Math.round(at), src.split(',')[1]])).toEqual([
      [50, 'Zmlyc3Q='],
      [200, 'c2Vjb25k'],
    ]);
  });

  it('counts time from the start of the recording when nothing is loaded', async () => {
    const { metrics, requests, frames } = await analyzeTrace(
      byTime([...recording(PAGE), work('RunTask', 50, 30), work('EvaluateScript', 55, 20, { url: APP })]),
    );
    expect(requests).toEqual([]);
    expect(metrics.map(({ name }) => name)).toEqual(['CLS']);
    expect(frames[0].start).toBeCloseTo(50);
  });

  it('counts time from the start of the recording when a page is left for another', async () => {
    const { requests } = await analyzeTrace(
      byTime([
        ...recording(PAGE),
        ...request('0', APP, { start: 10, sent: 30, headers: 40, end: 50 }),
        navigation(100),
        ...request('load-1', PAGE, { start: 101, sent: 121, headers: 200, end: 220 }, { resourceType: 'Document' }),
      ]),
    );
    expect(requests.map(({ start }) => Math.round(start))).toEqual([10, 101]);
  });

  it('rejects a trace without events', async () => {
    await expect(analyzeTrace([])).rejects.toThrow();
  });
});
