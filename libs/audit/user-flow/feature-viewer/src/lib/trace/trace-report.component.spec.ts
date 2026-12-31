import { type ComponentFixture, TestBed } from '@angular/core/testing';

import { TraceReportComponent } from './trace-report.component';
import { traceReportFixture } from './trace-report.fixture';

describe('TraceReportComponent', () => {
  let fixture: ComponentFixture<TraceReportComponent>;
  let element: HTMLElement;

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
    fixture = TestBed.createComponent(TraceReportComponent);
    fixture.componentRef.setInput('report', traceReportFixture);
    fixture.detectChanges();
    element = fixture.nativeElement;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const rows = () => element.querySelectorAll('[data-testid="trace-request"]');
  const click = (text: string) => {
    const target = [...element.querySelectorAll<HTMLElement>('button')].find(({ textContent }) =>
      textContent.includes(text),
    );
    expect(target, text).toBeDefined();
    target?.click();
    fixture.detectChanges();
  };
  const details = () => element.querySelector('#trace-frame-details')?.textContent;
  const press = (key: string) => {
    element.querySelector('canvas')?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    fixture.detectChanges();
  };

  it('collapses long waterfalls and filters them by type', () => {
    expect(rows()).toHaveLength(24);
    click('Show all 31');
    expect(rows()).toHaveLength(31);
    click('Scripts');
    expect(rows()).toHaveLength(2);
    expect(element.textContent).toContain('2 requests, 446 kB');
  });

  it('opens the details of one request at a time', () => {
    click('framework.js');
    const opened = () => element.querySelectorAll('viewer-trace-request-details');
    expect(opened()).toHaveLength(1);
    expect(opened()[0].textContent).toContain('TLS');
    expect(opened()[0].textContent).toContain('Render-blocking');
    click('cart');
    expect(opened()).toHaveLength(1);
    expect(opened()[0].textContent).toContain('500');
    click('cart');
    expect(opened()).toHaveLength(0);
  });

  it('starts the flame chart with the longest task and moves to others', () => {
    expect(details()).toContain('Evaluate script');
    expect(details()).toContain('https://shop.example/app.js');
    const range = () => element.querySelector<HTMLElement>('.window')?.style.left;
    const before = range();
    click('Rendering');
    expect(details()).toContain('Task');
    expect(range()).not.toBe(before);
  });

  it('selects frames with the keyboard', () => {
    press('ArrowDown');
    expect(details()).toContain('(anonymous)');
    press('ArrowDown');
    expect(details()).toContain('bootstrap');
    press('ArrowUp');
    expect(details()).toContain('(anonymous)');
  });

  it('zooms until the whole trace is visible', () => {
    const zoomOut = element.querySelector<HTMLButtonElement>('[aria-label="Zoom out"]');
    expect(zoomOut?.disabled).toBe(false);
    element.querySelector<HTMLButtonElement>('[aria-label="Show everything"]')?.click();
    fixture.detectChanges();
    expect(zoomOut?.disabled).toBe(true);
    expect(element.querySelector<HTMLElement>('.window')?.style.width).toBe('100%');
  });

  it('groups downloads by type and by host', () => {
    const groups = () => [...element.querySelectorAll('viewer-trace-downloads dt')].map((term) => term.textContent);
    expect(groups()).toEqual(['Images', 'Scripts', 'Fonts', 'CSS', 'HTML', 'Other']);
    click('By host');
    expect(groups()).toEqual(['cdn.example', 'shop.example']);
  });

  it('leaves out what a trace does not have', () => {
    fixture.componentRef.setInput('report', { ...traceReportFixture, requests: [], frames: [], longestTasks: [] });
    fixture.detectChanges();
    expect(element.textContent).not.toContain('Waterfall');
    expect(element.textContent).not.toContain('Main thread');
    expect(element.textContent).toContain('LCP');
  });
});
