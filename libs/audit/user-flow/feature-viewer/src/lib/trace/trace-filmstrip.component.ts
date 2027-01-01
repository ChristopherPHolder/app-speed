import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  input,
  signal,
} from '@angular/core';

import { countPictures, fillFilmstrip } from './filmstrip';
import { formatTime } from './trace-format';
import type { TraceScreenshot } from './trace-report';

/** What was on screen along the time axis, with as many pictures as fit. */
@Component({
  selector: 'viewer-trace-filmstrip',
  template: `
    @for (picture of pictures(); track $index) {
      <img [src]="picture.src" [alt]="picture.alt" (load)="$first && measure($event)" />
    }
  `,
  styles: `
    :host {
      display: grid;
      grid-auto-columns: minmax(0, 1fr);
      grid-auto-flow: column;
      gap: 2px;
    }
    img {
      box-sizing: border-box;
      width: 100%;
      border: 1px solid var(--mat-sys-outline-variant);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TraceFilmstripComponent {
  readonly screenshots = input.required<ReadonlyArray<TraceScreenshot>>();
  readonly endMs = input.required<number>();

  readonly #width = signal(0);
  /** Width / height of the pictures. */
  readonly #shape = signal(1);
  readonly #count = computed(() => countPictures(this.#width(), this.#shape()));
  protected readonly pictures = computed(() =>
    fillFilmstrip(this.screenshots(), this.endMs(), this.#count()).map(({ src, at }) => ({
      src,
      alt: `Page at ${formatTime(at)}`,
    })),
  );

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const size = new ResizeObserver(([{ contentRect }]) => this.#width.set(contentRect.width));
    afterNextRender(() => size.observe(host));
    inject(DestroyRef).onDestroy(() => size.disconnect());
  }

  protected measure({ target }: Event): void {
    if (target instanceof HTMLImageElement && target.naturalHeight > 0) {
      this.#shape.set(target.naturalWidth / target.naturalHeight);
    }
  }
}
