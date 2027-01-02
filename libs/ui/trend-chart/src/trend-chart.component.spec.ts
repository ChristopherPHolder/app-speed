import { type ComponentFixture, TestBed } from '@angular/core/testing';

import { TrendChartComponent } from './trend-chart.component';
import type { TrendChartPoint } from './trend-chart.types';
import { nearest, segments, timeTicks, valueTicks } from './trend-scale';

const HOUR = 3_600_000;
const start = new Date(2026, 8, 7, 0, 0).getTime();
const points: ReadonlyArray<TrendChartPoint> = [
  { id: 'a', at: start, value: 110, low: 100, high: 130 },
  { id: 'b', at: start + 6 * HOUR, value: 0, low: 0, high: 0 },
  { id: 'c', at: start + 12 * HOUR, value: null, failed: true },
  { id: 'd', at: start + 18 * HOUR, value: null },
  { id: 'e', at: start + 24 * HOUR, value: 180, low: 170, high: 190 },
];

describe('trend scale', () => {
  it.each([
    [188, [0, 50, 100, 150, 200]],
    [0.24, [0, 0.1, 0.2, 0.3]],
    [3200, [0, 1000, 2000, 3000, 4000]],
    [0, [0, 1]],
  ])('ends just above %s with round numbers', (highest, ticks) => {
    expect(valueTicks(highest)).toEqual(ticks);
  });

  it('labels hours for a short period and midnights for a long one', () => {
    const day = timeTicks(start + HOUR, start + 24 * HOUR, 4);
    expect(day.showsTime).toBe(true);
    expect(day.ticks.map((tick) => new Date(tick).getHours())).toEqual([6, 12, 18, 0]);
    const quarter = timeTicks(start + HOUR, start + 90 * 24 * HOUR, 6);
    expect(quarter.showsTime).toBe(false);
    expect(quarter.ticks.length).toBeLessThanOrEqual(6);
    expect(quarter.ticks.every((tick) => new Date(tick).getHours() === 0)).toBe(true);
    const narrow = timeTicks(start + 13 * HOUR, start + 7 * 24 * HOUR, 3);
    expect(narrow.ticks.map((tick) => new Date(tick).getDate())).toEqual([8, 11, 14]);
  });

  it('breaks the line at gaps and keeps a measured zero', () => {
    expect(segments(points).map((segment) => segment.map(({ value }) => value))).toEqual([[110, 0], [180]]);
  });

  it('finds the closest point', () => {
    expect(nearest(points, start + 8 * HOUR)).toBe(1);
    expect(nearest(points, start + 99 * HOUR)).toBe(4);
  });
});

describe('TrendChartComponent', () => {
  let fixture: ComponentFixture<TrendChartComponent>;
  let element: HTMLElement;
  const plot = () => element.querySelector<HTMLElement>('.plot') ?? expect.fail('There is no plot.');
  const press = (key: string) => {
    plot().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    fixture.detectChanges();
  };

  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn();
        disconnect = vi.fn();
      },
    );
    fixture = TestBed.createComponent(TrendChartComponent);
    element = fixture.nativeElement;
    fixture.componentRef.setInput('label', 'INP of Open cart');
    fixture.componentRef.setInput('points', points);
    fixture.componentRef.setInput('format', (value: number) => `${value} ms`);
    fixture.detectChanges();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('draws separate lines around gaps, and marks only failures', () => {
    expect(element.querySelector('path.line')?.getAttribute('d')?.match(/M/g)).toHaveLength(2);
    expect(element.querySelectorAll('g path.failure, svg > path.failure')).toHaveLength(1);
    expect(element.querySelectorAll('circle.dot:not(.active)')).toHaveLength(3);
  });

  it('starts the value axis at zero', () => {
    const ticks = [...element.querySelectorAll('.value-tick')].map((tick) => tick.textContent);
    expect(ticks).toEqual(['0 ms', '50 ms', '100 ms', '150 ms', '200 ms']);
    fixture.componentRef.setInput('max', 100);
    fixture.detectChanges();
    expect(element.querySelectorAll('.value-tick')[4].textContent).toBe('100 ms');
  });

  it('reads every point with the keyboard, starting at the latest', () => {
    const selected: Array<string | null> = [];
    fixture.componentInstance.selectedId.subscribe((id) => selected.push(id));
    expect(plot().getAttribute('role')).toBe('slider');
    expect(plot().getAttribute('aria-valuetext')).toBe('Sep 8, 00:00, 180 ms, Lowest to highest 170 ms – 190 ms');
    press('ArrowRight');
    press('ArrowLeft');
    expect(plot().getAttribute('aria-valuetext')).toBe('Sep 7, 18:00, Not measured');
    press('ArrowLeft');
    expect(plot().getAttribute('aria-valuetext')).toBe('Sep 7, 12:00, Failed');
    press('Home');
    expect(plot().getAttribute('aria-valuenow')).toBe('1');
    press('ArrowLeft');
    press('End');
    expect(selected.at(-1)).toBe('e');
    press('x');
    expect(selected.at(-1)).toBe('e');
  });

  it('previews a point on hover without selecting it, and selects it on click', () => {
    const at = { clientX: 50, bubbles: true };
    plot().dispatchEvent(new MouseEvent('pointermove', at));
    fixture.detectChanges();
    expect(element.querySelector('.tooltip')?.textContent).toContain('110 ms');
    expect(fixture.componentInstance.selectedId()).toBeNull();
    plot().dispatchEvent(new MouseEvent('pointerleave'));
    fixture.detectChanges();
    expect(element.querySelector('.tooltip')).toBeNull();
    plot().dispatchEvent(new MouseEvent('click', at));
    expect(fixture.componentInstance.selectedId()).toBe('a');
  });

  it('labels markers, and not on top of each other', () => {
    fixture.componentRef.setInput('markers', [
      { at: start + 6 * HOUR, label: 'Lighthouse 13.6' },
      { at: start + 7 * HOUR, label: 'Chrome 152' },
    ]);
    fixture.detectChanges();
    expect(element.querySelectorAll('.marker line')).toHaveLength(2);
    expect([...element.querySelectorAll('.marker text')].map((text) => text.textContent)).toEqual(['Lighthouse 13.6']);
  });

  it('is only a picture when compact', () => {
    fixture.componentRef.setInput('compact', true);
    fixture.detectChanges();
    expect(plot().getAttribute('aria-hidden')).toBe('true');
    expect(plot().hasAttribute('tabindex')).toBe(false);
    expect(element.querySelector('text, circle, .legend')).toBeNull();
  });

  it('handles no points and a single one', () => {
    fixture.componentRef.setInput('points', []);
    fixture.detectChanges();
    expect(plot().getAttribute('aria-valuetext')).toBe('No values yet');
    press('ArrowLeft');
    fixture.componentRef.setInput('points', [points[0]]);
    fixture.detectChanges();
    expect(element.querySelector('path.line')?.getAttribute('d')).toMatch(/^M[\d.]+ [\d.]+h0$/);
  });
});
