import { TestBed } from '@angular/core/testing';
import { FormControl } from '@angular/forms';
import { MatSelect } from '@angular/material/select';
import { By } from '@angular/platform-browser';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import type { Throttling } from '@app-speed/audit/core/domain';

import { AuditFormGroup } from './audit-builder-form';
import { ThrottlingFieldsComponent } from './throttling-fields.component';
import { describeDefault } from './throttling-presets';

const custom = { latencyMs: 10, downloadKbps: 20, uploadKbps: 30, cpuSlowdown: 2 };

const render = (throttling?: Throttling, readonly = false) => {
  const form = new AuditFormGroup({
    title: 'Home',
    device: 'mobile',
    throttling,
    steps: [{ type: 'customStep', step: 'snapshot' }],
  });
  const control: FormControl<Throttling | null> = form.controls.throttling;
  TestBed.configureTestingModule({ providers: [provideNoopAnimations()] });
  const fixture = TestBed.createComponent(ThrottlingFieldsComponent);
  fixture.componentRef.setInput('control', control);
  fixture.componentRef.setInput('readonly', readonly);
  fixture.componentRef.setInput('defaultLabel', 'Default');
  fixture.detectChanges();
  const select: MatSelect = fixture.debugElement.query(By.directive(MatSelect)).componentInstance;
  const choose = (value: string) => {
    select.selectionChange.emit({ source: select, value });
    fixture.detectChanges();
  };
  const inputs = () => Array.from<HTMLInputElement>(fixture.nativeElement.querySelectorAll('input'));
  const setDefault = (label: string | null) => {
    fixture.componentRef.setInput('defaultLabel', label);
    fixture.detectChanges();
  };
  return { form, control, select, choose, inputs, setDefault };
};

describe('ThrottlingFieldsComponent', () => {
  it('leaves throttling out of the audit by default', () => {
    const { form, choose, inputs } = render();
    expect(inputs()).toEqual([]);
    expect(form.toAudit()).not.toHaveProperty('throttling');

    choose('slow-4g');
    choose('default');
    expect(form.toAudit()).not.toHaveProperty('throttling');
  });

  it('shows no throttling when there is no default, and keeps the audit as it is', () => {
    const { form, select, choose, setDefault } = render();
    const ids = () => select.options.map(({ value }) => value);
    setDefault(null);
    expect(select.value).toBe('none');
    expect(ids()).not.toContain('default');
    expect(form.toAudit()).not.toHaveProperty('throttling');

    setDefault('Default');
    expect(select.value).toBe('default');
    expect(ids()).toContain('default');

    choose('slow-4g');
    setDefault(null);
    expect(select.value).toBe('slow-4g');
  });

  it.each([
    ['mobile', ['lighthouse'], 'Lighthouse default (Slow 4G, 4× slower CPU)'],
    ['desktop', ['lighthouse'], 'Lighthouse default (10 Mbps)'],
    ['mobile', ['trace', 'lighthouse'], 'Default (traces full speed, Lighthouse simulated)'],
    ['mobile', ['trace'], null],
    ['mobile', [], 'Default'],
  ] as const)('describes the default on %s for %j', (device, measurements, label) => {
    expect(describeDefault(device, measurements)).toBe(label);
  });

  it('starts custom values from the preset that was selected', () => {
    const { control, choose, inputs } = render();
    choose('fast-4g');
    expect(control.value).toEqual({ latencyMs: 165, downloadKbps: 8100, uploadKbps: 1350, cpuSlowdown: 4 });
    expect(inputs()).toEqual([]);

    choose('custom');
    expect(inputs().map(({ value }) => value)).toEqual(['165', '8100', '1350', '4']);
    inputs()[1].value = '500';
    inputs()[1].dispatchEvent(new Event('input'));
    expect(control.value?.downloadKbps).toBe(500);
    expect(control.valid).toBe(true);
  });

  it.each(['', '0', '21'])('makes the audit invalid when the CPU slowdown is "%s"', (value) => {
    const { form, inputs } = render(custom);
    inputs()[3].value = value;
    inputs()[3].dispatchEvent(new Event('input'));
    expect(form.controls.throttling.valid).toBe(false);
  });

  it('shows what a finished audit used without letting it change', () => {
    expect(render({ latencyMs: 0, downloadKbps: 0, uploadKbps: 0, cpuSlowdown: 1 }).select.value).toBe('none');
    TestBed.resetTestingModule();

    const { select, inputs } = render(custom, true);
    expect(select.value).toBe('custom');
    expect(select.disabled).toBe(true);
    expect(inputs().map(({ value, disabled }) => [value, disabled])).toEqual([
      ['10', true],
      ['20', true],
      ['30', true],
      ['2', true],
    ]);
  });
});
