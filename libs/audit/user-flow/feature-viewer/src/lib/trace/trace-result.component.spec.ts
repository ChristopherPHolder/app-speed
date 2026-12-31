import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideAuditBuilderIcons } from '@app-speed/audit/core/portal-ui/icons';
import type { TraceResult } from '@app-speed/audit/user-flow/domain';
import { NEVER, type Observable, of, throwError } from 'rxjs';

import { TraceAnalyzer, TraceTooLargeError } from './trace-analyzer';
import type { TraceReport } from './trace-report';
import { traceReportFixture } from './trace-report.fixture';
import { TraceResultComponent } from './trace-result.component';

const trace: TraceResult = {
  type: 'trace',
  name: 'Page load',
  file: 'trace-1.json.gz',
  sizeBytes: 3_100_000,
  durationMs: 6400,
};
const url = '/api/audits/user-flow/run-1/traces/trace-1.json.gz';

describe('TraceResultComponent', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn();
        disconnect = vi.fn();
      },
    );
    vi.stubGlobal('matchMedia', () => ({ addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterEach(() => {
    http.verify();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const render = async (
    result: Partial<TraceResult> = {},
    analysis: Observable<TraceReport> = of(traceReportFixture),
  ) => {
    const analyze = vi.fn(() => analysis);
    TestBed.configureTestingModule({
      imports: [TraceResultComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideAuditBuilderIcons(),
        { provide: TraceAnalyzer, useValue: { analyze } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(TraceResultComponent);
    fixture.componentRef.setInput('auditId', 'run-1');
    fixture.componentRef.setInput('trace', { ...trace, ...result });
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    const settle = async () => {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    };
    const button = (name: string) =>
      [...element.querySelectorAll('button')].find(
        ({ textContent, ariaLabel }) => ariaLabel === name || textContent.includes(name),
      );
    return { analyze, element, settle, button };
  };

  it('downloads, analyses and shows a trace', async () => {
    const { analyze, element, settle, button } = await render();
    expect(element.textContent).toContain('Loading trace');
    expect(button('Download trace, 3.1 MB')?.disabled).toBe(true);

    const file = new Blob(['trace']);
    http.expectOne(url).flush(file);
    await settle();

    expect(analyze).toHaveBeenCalledExactlyOnceWith(file);
    expect(element.textContent).toContain('First byte');
    expect(element.textContent).toContain('Waterfall');
    expect(element.textContent).toContain('Main thread');
    expect(button('Download trace, 3.1 MB')?.disabled).toBe(false);
  });

  it('says that it analyses and still offers the download', async () => {
    const { element, settle, button } = await render({}, NEVER);
    http.expectOne(url).flush(new Blob(['trace']));
    await settle();
    expect(element.textContent).toContain('Analysing trace');
    expect(button('Download trace, 3.1 MB')?.disabled).toBe(false);
  });

  it('shows the conditions of the recording', async () => {
    const { element } = await render({
      incomplete: true,
      throttling: { latencyMs: 165, downloadKbps: 8100, uploadKbps: 1350, cpuSlowdown: 4 },
    });
    http.expectOne(url);
    expect(element.textContent).toContain('Incomplete');
    expect(element.textContent).toContain('8.1 Mbps, 165 ms latency, 4× slower CPU');
  });

  it.each([
    [404, 'Trace not found'],
    [403, 'No access to this trace'],
  ])('explains status %d', async (status, message) => {
    const { element, settle, button } = await render();
    http.expectOne(url).flush(new Blob(), { status, statusText: 'Error' });
    await settle();
    expect(element.querySelector('[role="alert"]')?.textContent).toContain(message);
    expect(button('Try again')).toBeUndefined();
  });

  it('loads again after a network problem', async () => {
    const { element, settle, button } = await render();
    http.expectOne(url).error(new ProgressEvent('error'));
    await settle();
    expect(element.textContent).toContain('Trace not loaded');

    button('Try again')?.click();
    await settle();
    http.expectOne(url).flush(new Blob(['trace']));
    await settle();
    expect(element.textContent).toContain('Waterfall');
  });

  it('offers traces that are too large to show as a download', async () => {
    const { element, settle, button } = await render(
      {},
      throwError(() => new TraceTooLargeError()),
    );
    http.expectOne(url).flush(new Blob(['trace']));
    await settle();
    expect(element.textContent).toContain('Trace too large to show here');
    expect(button('Download trace, 3.1 MB')?.disabled).toBe(false);
  });
});
