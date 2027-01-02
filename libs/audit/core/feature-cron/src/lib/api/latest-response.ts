import { HttpClient } from '@angular/common/http';
import { computed, effect, inject, signal, untracked } from '@angular/core';

/**
 * Reads `url` whenever it changes, and on `reload`. `value` keeps the last answer while the next one loads, so that
 * nothing flashes. A request that is no longer needed is cancelled. Call it in an injection context.
 *
 * It replaces `httpResource`, which Angular bundles with `HttpClient`: one lazy page that uses it adds 7 kB to the first
 * download of the portal.
 */
export const latestResponse = <T>(url: () => string | undefined) => {
  const http = inject(HttpClient);
  const current = computed(url);
  const reloads = signal(0);
  const value = signal<T | undefined>(undefined);
  const error = signal<unknown>(undefined);
  const isLoading = signal(true);

  effect((onCleanup) => {
    reloads();
    const target = current();
    isLoading.set(target !== undefined);
    error.set(undefined);
    if (target === undefined) return;
    const request = untracked(() =>
      http.get<T>(target).subscribe({
        next: (response) => value.set(response),
        error: (problem: unknown) => {
          error.set(problem);
          isLoading.set(false);
        },
        complete: () => isLoading.set(false),
      }),
    );
    onCleanup(() => request.unsubscribe());
  });

  return {
    value: value.asReadonly(),
    error: error.asReadonly(),
    isLoading: isLoading.asReadonly(),
    reload: () => reloads.update((count) => count + 1),
  };
};
