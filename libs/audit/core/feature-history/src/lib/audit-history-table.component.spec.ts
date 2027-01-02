import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, beforeEach, expect, it, vi } from 'vitest';
import { AuditRunSummary } from './api/audit-history.models';
import { AuditHistoryTableComponent } from './components/audit-history-table.component';

@Component({
  standalone: true,
  imports: [AuditHistoryTableComponent],
  template: `
    <ui-audit-history-table
      [runs]="runs()"
      (runSelected)="onRunSelected($event)"
      (measurementTypeChanged)="onMeasurementType($event)"
      (includeCronAuditsChanged)="onIncludeCronAudits($event)"
    />
  `,
})
class TestHostComponent {
  runs = signal<AuditRunSummary[]>([
    {
      kind: 'user-flow',
      auditId: 'audit-1',
      title: 'UI Audit',
      status: 'SCHEDULED',
      resultStatus: null,
      queuePosition: 0,
      createdAt: new Date('2026-03-03T10:00:00.000Z').toISOString(),
      startedAt: null,
      completedAt: null,
      durationMs: null,
    },
  ]);

  onRunSelected = vi.fn();
  onMeasurementType = vi.fn();
  onIncludeCronAudits = vi.fn();
}

describe('AuditHistoryTableComponent', () => {
  let fixture: ComponentFixture<TestHostComponent>;
  let host: TestHostComponent;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TestHostComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(TestHostComponent);
    host = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('renders readable run metadata and opens the selected audit', () => {
    expect(fixture.nativeElement.textContent).toContain('User flow');
    expect(fixture.nativeElement.textContent).toContain('audit-1');

    const element: HTMLElement = fixture.nativeElement;
    element.querySelector<HTMLButtonElement>('.audit-title')?.click();
    expect(host.onRunSelected).toHaveBeenCalledExactlyOnceWith(host.runs()[0]);
  });

  it('shows what each run measures, also for older audits with both types', async () => {
    host.runs.set([
      { ...host.runs()[0], measurementTypes: ['trace'] },
      { ...host.runs()[0], auditId: 'audit-2', measurementTypes: ['lighthouse', 'trace'] },
    ]);
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    await fixture.whenStable();
    const element: HTMLElement = fixture.nativeElement;
    expect(
      Array.from(element.querySelectorAll('.metadata > span:first-child'), (label) => label.textContent?.trim()),
    ).toEqual(['Trace', 'Lighthouse, Trace']);
  });

  it('offers a filter for every measurement type and keeps one selected', async () => {
    const element: HTMLElement = fixture.nativeElement;
    const chips = Array.from(
      element.querySelectorAll<HTMLButtonElement>('[aria-label="Filter by measurement type"] button'),
    );
    expect(chips.map((chip) => chip.textContent?.trim())).toEqual(['All types', 'Lighthouse', 'Trace']);
    chips[0].click();
    await fixture.whenStable();
    expect(host.onMeasurementType).not.toHaveBeenCalled();
    expect(chips[0].getAttribute('aria-selected')).toBe('true');
    chips[2].click();
    expect(host.onMeasurementType).toHaveBeenCalledExactlyOnceWith('trace');
  });

  it('marks the runs of Cron Audits and offers to include them', async () => {
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector('.cron-badge')).toBeNull();
    host.runs.set([{ ...host.runs()[0], cronAuditId: 'cron-1' }]);
    fixture.changeDetectorRef.markForCheck();
    await fixture.whenStable();
    expect(element.querySelector('.cron-badge')?.textContent).toContain('Cron Audit');
    element.querySelector<HTMLButtonElement>('[aria-label="Runs of Cron Audits"] button')?.click();
    expect(host.onIncludeCronAudits).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('expands run details without navigating, then collapses them', async () => {
    const element: HTMLElement = fixture.nativeElement;
    const toggle = element.querySelector<HTMLButtonElement>('.details-toggle');
    const details = element.querySelector<HTMLTableRowElement>('.detail-row');
    expect(details?.hidden).toBe(true);
    toggle?.click();
    await fixture.whenStable();
    expect(details?.hidden).toBe(false);
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    expect(details?.textContent).toContain('Not started');
    expect(host.onRunSelected).not.toHaveBeenCalled();
    toggle?.click();
    await fixture.whenStable();
    expect(details?.hidden).toBe(true);
  });

  it('distinguishes failed results from completed runs and formats duration', async () => {
    host.runs.set([{ ...host.runs()[0], status: 'COMPLETE', resultStatus: 'FAILURE', durationMs: 75778 }]);
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    await fixture.whenStable();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector('.status')?.textContent).toContain('Failed');
    expect(element.querySelector('td.duration')?.textContent).toBe('1m 16s');
    expect(element.querySelector('.queue')).toBeNull();
  });

  it('marks audits scheduled by an AI client', async () => {
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector('.source-badge')).toBeNull();
    host.runs.set([
      { ...host.runs()[0], source: 'mcp', clientName: 'ChatGPT' },
      { ...host.runs()[0], auditId: 'audit-2', source: 'mcp', clientName: null },
      { ...host.runs()[0], auditId: 'audit-3', source: 'portal', clientName: null },
    ]);
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(Array.from(element.querySelectorAll('.source-badge'), (badge) => badge.textContent?.trim())).toEqual([
      'via ChatGPT',
      'via MCP client',
    ]);
  });
});
