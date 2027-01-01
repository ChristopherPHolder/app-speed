import { FormArray, FormControl, FormGroup, type ValidatorFn, Validators } from '@angular/forms';
import { Schema } from 'effect';
import { ThrottlingSchema, type DeviceType, type Throttling } from '@app-speed/audit/core/domain';
import {
  measurementTypes,
  type MeasurementType,
  type UserFlowAuditDefinition,
  type UserFlowAuditStep,
} from '@app-speed/audit/user-flow/domain';
import { AuditDetails } from '../audit-details';
import { BuilderStepFormGroup, findStepSpec } from '../step-form';

const isThrottling = Schema.is(ThrottlingSchema);
const validThrottling: ValidatorFn = ({ value }) =>
  value === null || isThrottling(value) ? null : { throttling: true };

export type StepSelection = string;
export type Step = UserFlowAuditStep | { type: '' };

export class AuditFormGroup extends FormGroup<{
  title: FormControl<string>;
  device: FormControl<DeviceType>;
  timeout: FormControl<number>;
  /** Null leaves the network and CPU to each measurement. */
  throttling: FormControl<Throttling | null>;
  steps: FormArray<StepFormGroup>;
}> {
  constructor(audit: AuditDetails) {
    super({
      title: new FormControl<string>(audit.title, {
        validators: [Validators.required],
        nonNullable: true,
      }),
      device: new FormControl<DeviceType>(audit.device, {
        validators: [Validators.required],
        nonNullable: true,
      }),
      timeout: new FormControl<number>(audit.timeout ?? 30000, {
        validators: [Validators.required],
        nonNullable: true,
      }),
      throttling: new FormControl<Throttling | null>(audit.throttling ?? null, { validators: [validThrottling] }),
      steps: new FormArray<StepFormGroup>(
        audit.steps.map((step) => new StepFormGroup(step)),
        { validators: [Validators.required] },
      ),
    });
  }

  toAudit(): AuditDetails {
    const { throttling, ...audit } = this.getRawValue();
    return { ...audit, ...(throttling ? { throttling } : {}) } as unknown as AuditDetails;
  }

  /** Goes by the selected steps alone, so a step with an invalid field counts too. */
  measurementTypes(): readonly MeasurementType[] {
    const steps = this.controls.steps.controls.map(({ selectionControl }) => ({
      type: 'customStep',
      step: selectionControl.value,
    }));
    return measurementTypes(steps as unknown as UserFlowAuditDefinition['steps']);
  }

  addStepAt(index: number) {
    if (this.disabled || this.controls.steps.disabled) {
      return;
    }

    this.controls.steps.insert(index, new StepFormGroup({ type: '' }));
  }

  removeStepAt(index: number) {
    if (this.disabled || this.controls.steps.disabled) {
      return;
    }

    this.controls.steps.removeAt(index);
  }
}

export class StepFormGroup extends BuilderStepFormGroup {
  readonly selectionControl = new FormControl<StepSelection | ''>('', {
    validators: [Validators.required],
    nonNullable: true,
  });

  constructor(step: Step | UserFlowAuditStep) {
    super();

    const selection = stepSelectionFromStep(step);

    this.selectionControl.setValue(selection);
    this.resetStepControls(selection, isSelectedStep(step) ? step : undefined);
  }

  resetStepControls(stepSelection: StepSelection | '', step?: UserFlowAuditStep): void {
    if (this.disabled) {
      return;
    }

    if (this.selectionControl.value !== stepSelection) {
      this.selectionControl.setValue(stepSelection, { emitEvent: false });
    }

    if (!stepSelection) {
      this.resetSpec();
      return;
    }

    this.resetSpec(findStepSpec(stepSelection), step as Record<string, unknown> | undefined);
  }

  override disable(opts?: { onlySelf?: boolean; emitEvent?: boolean }): void {
    super.disable(opts);
    this.selectionControl.disable(opts);
  }

  override enable(opts?: { onlySelf?: boolean; emitEvent?: boolean }): void {
    super.enable(opts);
    this.selectionControl.enable(opts);
  }
}

const stepSelectionFromStep = (step: Step | UserFlowAuditStep): StepSelection | '' => {
  if (step.type === '') {
    return '';
  }

  return step.type === 'customStep' ? step.step : step.type;
};

const isSelectedStep = (step: Step | UserFlowAuditStep): step is UserFlowAuditStep => step.type !== '';
