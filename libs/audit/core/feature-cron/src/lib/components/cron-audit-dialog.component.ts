import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import { MatButtonToggle, MatButtonToggleGroup } from '@angular/material/button-toggle';
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogClose,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from '@angular/material/dialog';
import { MatError, MatFormField, MatHint, MatLabel, MatSuffix } from '@angular/material/form-field';
import { MatIcon } from '@angular/material/icon';
import { MatInput } from '@angular/material/input';
import { MatOption, MatSelect } from '@angular/material/select';
import {
  CRON_INTERVAL_HOURS,
  CRON_PAUSE_AFTER_FAILURES,
  CRON_SAMPLE_OPTIONS,
  type CronSettings,
  cronRunsPerMonth,
  DEFAULT_CRON_SETTINGS,
  hoursUntilPause,
} from '@app-speed/audit/core/domain';
import { MessageComponent } from '@app-speed/ui/message';
import { finalize, map, type Observable } from 'rxjs';

import { CronAuditApiService, cronAuditsResource, problemOf } from '../api/cron-audit-api.service';

export type CronAuditDialogData =
  /** Repeats an audit that succeeded. */
  | { readonly auditId: string }
  /** Changes the settings of a Cron Audit. */
  | { readonly cronAuditId: string; readonly settings: CronSettings };

/** The Cron Audit that was created or changed. */
export type CronAuditDialogResult = string;

const wholeNumber = Validators.pattern(/^\d+$/);

@Component({
  selector: 'ui-cron-audit-dialog',
  imports: [
    MatButton,
    MatButtonToggle,
    MatButtonToggleGroup,
    MatDialogActions,
    MatDialogClose,
    MatDialogContent,
    MatDialogTitle,
    MatError,
    MatFormField,
    MatHint,
    MatIcon,
    MatInput,
    MatLabel,
    MatOption,
    MatSelect,
    MatSuffix,
    MessageComponent,
    ReactiveFormsModule,
  ],
  template: `
    <h2 mat-dialog-title>{{ auditId ? 'Repeat this audit' : 'Cron Audit settings' }}</h2>
    <form [formGroup]="form" (ngSubmit)="save()">
      <mat-dialog-content>
        @if (replaceable().length) {
          <mat-button-toggle-group
            aria-label="What to repeat"
            hideSingleSelectionIndicator
            [value]="replacing()"
            (change)="replacing.set($event.value)"
          >
            <mat-button-toggle [value]="false">New Cron Audit</mat-button-toggle>
            <mat-button-toggle [value]="true">Replace a journey</mat-button-toggle>
          </mat-button-toggle-group>
        }
        @if (replacing()) {
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Cron Audit</mat-label>
            <mat-select [value]="target()" (selectionChange)="target.set($event.value)">
              @for (cronAudit of replaceable(); track cronAudit.cronAuditId) {
                <mat-option [value]="cronAudit.cronAuditId">{{ cronAudit.title }}</mat-option>
              }
            </mat-select>
            <mat-hint>Its settings and charts stay</mat-hint>
          </mat-form-field>
        } @else {
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Every</mat-label>
            <input matInput type="number" formControlName="intervalHours" [min]="hours.minimum" [max]="hours.maximum" />
            <span matTextSuffix>{{ form.value.intervalHours === 1 ? 'hour' : 'hours' }}</span>
            <mat-error>A whole number from {{ hours.minimum }} to {{ hours.maximum }}</mat-error>
          </mat-form-field>
          <div class="field">
            <span id="cron-samples">Runs per check</span>
            <mat-button-toggle-group
              aria-labelledby="cron-samples"
              hideSingleSelectionIndicator
              formControlName="samples"
            >
              @for (option of sampleOptions; track option) {
                <mat-button-toggle [value]="option">{{ option }}</mat-button-toggle>
              }
            </mat-button-toggle-group>
          </div>
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Pause after</mat-label>
            <input
              matInput
              type="number"
              formControlName="pauseAfterFailures"
              [min]="failures.minimum"
              [max]="failures.maximum"
            />
            <span matTextSuffix class="unit">{{
              form.value.pauseAfterFailures === 1 ? 'failure' : 'failures in a row'
            }}</span>
            @if (settings(); as settings) {
              <mat-hint>{{ pauseHint(settings) }}</mat-hint>
            }
            <mat-error>A whole number from {{ failures.minimum }} to {{ failures.maximum }}</mat-error>
          </mat-form-field>
          <p class="volume" role="status">
            <mat-icon aria-hidden="true">speed</mat-icon>
            @if (settings(); as settings) {
              <span
                ><strong>≈ {{ runsPerMonth(settings) }}</strong> runs a month</span
              >
            } @else {
              –
            }
          </p>
        }
        @if (error(); as error) {
          <ui-message tone="error">{{ error }}</ui-message>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button matButton mat-dialog-close type="button">Cancel</button>
        <button matButton="filled" type="submit" disabledInteractive [disabled]="saving() || !valid()">
          {{ auditId ? (replacing() ? 'Replace' : 'Start') : 'Save' }}
        </button>
      </mat-dialog-actions>
    </form>
  `,
  styles: `
    mat-dialog-content {
      display: grid;
      gap: var(--ui-space-5);
    }
    /* Keeps the floating label inside the scrolling content. */
    mat-form-field {
      margin-top: var(--ui-space-1);
    }
    mat-button-toggle {
      flex: 1;
    }
    .unit {
      white-space: nowrap;
    }
    .field {
      display: grid;
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-body-medium);
      gap: var(--ui-space-2);
    }
    .volume {
      display: flex;
      margin: 0;
      padding: var(--ui-space-3) var(--ui-space-4);
      border-radius: var(--mat-sys-corner-medium);
      background: var(--mat-sys-surface-container-highest);
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-body-large);
      align-items: center;
      gap: var(--ui-space-3);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CronAuditDialogComponent {
  private readonly data = inject<CronAuditDialogData>(MAT_DIALOG_DATA);
  private readonly api = inject(CronAuditApiService);
  private readonly dialog = inject<MatDialogRef<CronAuditDialogComponent, CronAuditDialogResult>>(MatDialogRef);

  protected readonly auditId = 'auditId' in this.data ? this.data.auditId : null;
  protected readonly hours = CRON_INTERVAL_HOURS;
  protected readonly failures = CRON_PAUSE_AFTER_FAILURES;
  protected readonly sampleOptions = CRON_SAMPLE_OPTIONS;
  protected readonly runsPerMonth = (settings: CronSettings) => cronRunsPerMonth(settings).toLocaleString('en');

  private readonly initial = 'settings' in this.data ? this.data.settings : DEFAULT_CRON_SETTINGS;
  private readonly builder = inject(NonNullableFormBuilder);
  protected readonly form = this.builder.group({
    intervalHours: [this.initial.intervalHours, [Validators.required, wholeNumber, ...within(CRON_INTERVAL_HOURS)]],
    samples: [this.initial.samples],
    pauseAfterFailures: [
      this.initial.pauseAfterFailures,
      [Validators.required, wholeNumber, ...within(CRON_PAUSE_AFTER_FAILURES)],
    ],
  });
  /** `null` while a field is invalid. */
  protected readonly settings = toSignal(
    this.form.valueChanges.pipe(map(() => (this.form.valid ? this.form.getRawValue() : null))),
    { initialValue: this.initial },
  );

  private readonly cronAudits = cronAuditsResource(() => this.auditId !== null);
  protected readonly replaceable = computed(() =>
    this.cronAudits.hasValue() ? this.cronAudits.value().filter(({ canManage }) => canManage) : [],
  );
  protected readonly replacing = signal(false);
  protected readonly target = signal<string | null>(null);
  protected readonly saving = signal(false);
  protected readonly error = signal('');
  protected readonly valid = computed(() => (this.replacing() ? this.target() !== null : this.settings() !== null));

  constructor() {
    effect(() => {
      const [only, ...others] = this.replaceable();
      if (only && others.length === 0) this.target.set(only.cronAuditId);
    });
  }

  protected pauseHint(settings: CronSettings) {
    const hours = hoursUntilPause(settings);
    return hours === 0 ? 'At the first failed check' : `~${hours} hours after the first failure`;
  }

  protected save(): void {
    const settings = this.settings();
    const target = this.target();
    if (this.saving() || !this.valid()) return;
    if ('cronAuditId' in this.data && settings) this.submit(this.change(this.data.cronAuditId, { settings }));
    else if (this.auditId === null) return;
    else if (this.replacing() && target) this.submit(this.change(target, { auditId: this.auditId }));
    else if (settings)
      this.submit(this.api.create({ auditId: this.auditId, ...settings }).pipe(map(({ cronAuditId }) => cronAuditId)));
  }

  private change(id: string, request: Parameters<CronAuditApiService['update']>[1]) {
    return this.api.update(id, request).pipe(map(() => id));
  }

  private submit(request: Observable<CronAuditDialogResult>): void {
    this.saving.set(true);
    this.error.set('');
    request.pipe(finalize(() => this.saving.set(false))).subscribe({
      next: (id) => this.dialog.close(id),
      error: (error: unknown) => this.error.set(problemOf(error, 'This could not be saved. Please try again.')),
    });
  }
}

function within({ minimum, maximum }: { readonly minimum: number; readonly maximum: number }) {
  return [Validators.min(minimum), Validators.max(maximum)];
}
