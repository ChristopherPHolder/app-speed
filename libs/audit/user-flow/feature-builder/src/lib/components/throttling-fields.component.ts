import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  type OnInit,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatOption } from '@angular/material/core';
import { MatError, MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatSelect } from '@angular/material/select';
import type { Throttling } from '@app-speed/audit/core/domain';

import { provideBuilderFormFieldDefaults } from './form-field-defaults';
import { findPreset, NO_THROTTLING, THROTTLING_PRESETS } from './throttling-presets';

const DEFAULT = 'default';
const CUSTOM = 'custom';

const limit = (minimum: number, maximum?: number) =>
  new FormControl(minimum, {
    nonNullable: true,
    validators: [
      Validators.required,
      Validators.min(minimum),
      ...(maximum === undefined ? [] : [Validators.max(maximum)]),
    ],
  });

/** Chooses the network and CPU of an audit. Lays its fields out in the grid of the form that contains it. */
@Component({
  selector: 'ui-throttling-fields',
  template: `
    <mat-form-field appearance="outline" class="choice">
      <mat-label>Throttling</mat-label>
      <mat-select
        data-testid="throttling-select"
        [value]="selected()"
        [disabled]="readonly()"
        (selectionChange)="choose($event.value)"
      >
        @if (defaultLabel(); as label) {
          <mat-option [value]="DEFAULT">{{ label }}</mat-option>
        }
        @for (preset of PRESETS; track preset.id) {
          <mat-option [value]="preset.id">{{ preset.label }}</mat-option>
        }
        <mat-option [value]="CUSTOM">Custom</mat-option>
      </mat-select>
    </mat-form-field>
    @if (choice() === CUSTOM) {
      <div class="custom" role="group" aria-label="Custom throttling" [formGroup]="custom">
        <mat-form-field appearance="outline">
          <mat-label>Latency (ms)</mat-label>
          <input matInput type="number" min="0" formControlName="latencyMs" />
          <mat-error>Enter 0 or more.</mat-error>
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Download (kbps)</mat-label>
          <input matInput type="number" min="0" formControlName="downloadKbps" />
          <mat-error>Enter 0 or more.</mat-error>
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Upload (kbps)</mat-label>
          <input matInput type="number" min="0" formControlName="uploadKbps" />
          <mat-error>Enter 0 or more.</mat-error>
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>CPU slowdown (×)</mat-label>
          <input matInput type="number" min="1" max="20" formControlName="cpuSlowdown" />
          <mat-error>Enter 1 to 20.</mat-error>
        </mat-form-field>
      </div>
    }
  `,
  styles: `
    :host {
      display: contents;
    }
    .custom {
      display: grid;
      grid-column: 1 / -1;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: var(--ui-space-4);
    }
    @media (width >= 600px) {
      /* Its options say more than the other fields of a row. */
      .choice {
        grid-column: span 2;
      }
    }
    @media (width >= 840px) {
      .custom {
        grid-template-columns: repeat(4, minmax(0, 1fr));
      }
    }
  `,
  imports: [MatError, MatFormField, MatInput, MatLabel, MatOption, MatSelect, ReactiveFormsModule],
  providers: [provideBuilderFormFieldDefaults()],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ThrottlingFieldsComponent implements OnInit {
  readonly control = input.required<FormControl<Throttling | null>>();
  readonly readonly = input(false);
  /** What happens without throttling, or null when that is the same as the preset `none`. */
  readonly defaultLabel = input.required<string | null>();

  protected readonly DEFAULT = DEFAULT;
  protected readonly CUSTOM = CUSTOM;
  protected readonly PRESETS = THROTTLING_PRESETS;
  protected readonly choice = signal<string>(DEFAULT);
  protected readonly selected = computed(() =>
    this.choice() === DEFAULT && this.defaultLabel() === null ? NO_THROTTLING : this.choice(),
  );
  protected readonly custom = new FormGroup({
    latencyMs: limit(0),
    downloadKbps: limit(0),
    uploadKbps: limit(0),
    cpuSlowdown: limit(1, 20),
  });
  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    effect(() => {
      if (this.readonly()) this.custom.disable({ emitEvent: false });
      else this.custom.enable({ emitEvent: false });
    });
  }

  ngOnInit(): void {
    const throttling = this.control().value;
    if (throttling) {
      this.choice.set(findPreset(throttling)?.id ?? CUSTOM);
      this.custom.setValue(throttling, { emitEvent: false });
    }
    this.custom.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.control().setValue(this.custom.getRawValue()));
  }

  /** Custom starts from the values that were selected before, so a preset can be adjusted. */
  protected choose(choice: string): void {
    this.choice.set(choice);
    if (choice === DEFAULT) return this.control().setValue(null);
    const preset = this.PRESETS.find(({ id }) => id === choice);
    this.custom.setValue(preset?.throttling ?? this.custom.getRawValue());
  }
}
