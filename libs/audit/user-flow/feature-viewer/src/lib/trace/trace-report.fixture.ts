import type { TraceFrame, TraceReport, TraceRequest, WorkType } from './trace-report';

const END_MS = 2400;

type RequestFixture = Pick<TraceRequest, 'url' | 'type' | 'start' | 'sent' | 'firstByte' | 'end' | 'bytes'> &
  Partial<TraceRequest>;

const request = (fixture: RequestFixture): TraceRequest => ({
  dns: 0,
  connect: 0,
  tls: 0,
  status: 200,
  protocol: 'h2',
  priority: 'High',
  renderBlocking: false,
  failed: false,
  cached: false,
  ...fixture,
});

const site = 'https://shop.example';
const cdn = 'https://cdn.example';

const requests: ReadonlyArray<TraceRequest> = [
  request({
    url: `${site}/`,
    type: 'html',
    start: 2,
    sent: 110,
    firstByte: 520,
    end: 548,
    bytes: 24_000,
    dns: 48,
    connect: 58,
    tls: 36,
    priority: 'Highest',
  }),
  request({
    url: `${site}/styles/main.css`,
    type: 'style',
    start: 530,
    sent: 534,
    firstByte: 610,
    end: 640,
    bytes: 38_000,
    priority: 'Highest',
    renderBlocking: true,
  }),
  request({
    url: `${cdn}/framework.js`,
    type: 'script',
    start: 531,
    sent: 602,
    firstByte: 655,
    end: 730,
    bytes: 182_000,
    dns: 22,
    connect: 46,
    tls: 24,
    renderBlocking: true,
  }),
  request({
    url: `${site}/app.js`,
    type: 'script',
    start: 532,
    sent: 540,
    firstByte: 640,
    end: 760,
    bytes: 264_000,
  }),
  request({
    url: `${cdn}/fonts/inter.woff2`,
    type: 'font',
    start: 650,
    sent: 662,
    firstByte: 700,
    end: 742,
    bytes: 96_000,
  }),
  request({
    url: `${site}/images/hero.avif`,
    type: 'image',
    start: 655,
    sent: 690,
    firstByte: 780,
    end: 930,
    bytes: 148_000,
  }),
  request({
    url: `${site}/api/cart`,
    type: 'other',
    start: 980,
    sent: 984,
    firstByte: 1240,
    end: 1244,
    bytes: 900,
    status: 500,
    failed: true,
  }),
  ...Array.from({ length: 24 }, (_, index) =>
    request({
      url: `${cdn}/products/${index + 1}.avif`,
      type: 'image',
      start: 1010 + index * 12,
      sent: 1030 + index * 14,
      firstByte: 1100 + index * 22,
      end: 1140 + index * 30,
      bytes: 12_000 + index * 900,
      priority: 'Low',
    }),
  ),
];

const work = (
  type: WorkType,
  name: string,
  start: number,
  duration: number,
  depth: number,
  url?: string,
): TraceFrame => ({
  type,
  name,
  start,
  duration,
  self: duration / 2,
  depth,
  ...(url ? { url } : {}),
});

const app = `${site}/app.js`;
const framework = `${cdn}/framework.js`;

const frames: ReadonlyArray<TraceFrame> = [
  work('system', 'Task', 552, 18, 0),
  work('loading', 'Parse HTML', 553, 16, 1, `${site}/`),
  work('system', 'Task', 645, 24, 0),
  work('rendering', 'Recalculate style', 646, 9, 1),
  work('rendering', 'Layout', 656, 12, 1),
  work('system', 'Task', 780, 138, 0),
  work('scripting', 'Evaluate script', 781, 136, 1, app),
  work('scripting', '(anonymous)', 784, 131, 2, app),
  work('scripting', 'bootstrap', 786, 126, 3, app),
  work('scripting', 'createStore', 788, 24, 4, app),
  work('scripting', 'render', 814, 96, 4, framework),
  work('scripting', 'mountComponent', 816, 40, 5, framework),
  work('scripting', 'ProductList', 818, 34, 6, app),
  work('scripting', 'formatPrice', 822, 20, 7, app),
  work('scripting', 'mountComponent', 858, 48, 5, framework),
  work('scripting', 'Carousel', 860, 30, 6, app),
  work('rendering', 'Layout', 868, 14, 7),
  work('system', 'Task', 935, 32, 0),
  work('rendering', 'Layout', 936, 14, 1),
  work('painting', 'Paint', 951, 9, 1),
  work('painting', 'Commit', 961, 4, 1),
  work('system', 'Task', 1246, 22, 0),
  work('scripting', 'Run microtasks', 1247, 20, 1),
  work('scripting', 'showCartError', 1248, 17, 2, app),
];

const activityAt = (time: number) => {
  const sliceMs = END_MS / 150;
  const slice = { scripting: 0, rendering: 0, painting: 0, loading: 0, system: 0 };
  for (let ms = time; ms < time + sliceMs; ms++) {
    const innermost = frames.findLast(({ start, duration }) => start <= ms && ms < start + duration);
    if (innermost) slice[innermost.type] += 1;
  }
  return slice;
};

const screenshot = (elements: string) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 100"><path fill="#fff" d="M0 0h160v100H0z"/>${elements}</svg>`,
  )}`;
const emptyPage = screenshot('');
const header = '<path fill="#1f5f8b" d="M0 0h160v14H0z"/><path fill="#c9d3dc" d="M10 24h90v8H10zM10 38h60v5H10z"/>';
const textPage = screenshot(header);
const fullPage = screenshot(
  `${header}<path fill="#e4b062" d="M10 50h66v40H10z"/><path fill="#7fa88b" d="M84 50h66v40H84z"/>`,
);

/** The same page on a phone. */
export const phoneScreenshots = [emptyPage, textPage, fullPage].map((src, index) => ({
  at: [0, 962, 1120][index],
  src: encodeURI(decodeURIComponent(src).replace('0 0 160 100', '0 0 80 160').replace('v100H0z', 'v160H0z')).replaceAll(
    '#',
    '%23',
  ),
}));

/** A made-up shop with a long task, a failed request and enough images to collapse the waterfall. */
export const traceReportFixture: TraceReport = {
  endMs: END_MS,
  metrics: [
    { name: 'First byte', value: 520, status: 'pass' },
    { name: 'FCP', value: 962, status: 'pass' },
    { name: 'LCP', value: 1120, status: 'pass' },
    { name: 'Load', value: 1838 },
    { name: 'CLS', value: 0.31, status: 'alert' },
  ],
  markers: [
    { label: 'FCP', at: 962 },
    { label: 'LCP', at: 1120 },
    { label: 'Load', at: 1838 },
  ],
  screenshots: [
    { at: 0, src: emptyPage },
    { at: 962, src: textPage },
    { at: 1120, src: fullPage },
  ],
  requests,
  activity: Array.from({ length: 150 }, (_, index) => activityAt((index * END_MS) / 150)),
  frames,
  longestTasks: [
    { type: 'scripting', start: 780, duration: 138, url: app },
    { type: 'rendering', start: 935, duration: 32 },
    { type: 'rendering', start: 645, duration: 24 },
    { type: 'scripting', start: 1246, duration: 22, url: app },
    { type: 'loading', start: 552, duration: 18 },
  ],
};
