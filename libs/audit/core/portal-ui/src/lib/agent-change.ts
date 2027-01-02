import { DestroyRef, DOCUMENT, inject } from '@angular/core';

const AGENT_CHANGE = 'app-speed:agent-change';

/** Tells the open page that an agent in the browser changed something. */
export const announceAgentChange = (document: Document) => document.dispatchEvent(new Event(AGENT_CHANGE));

/**
 * Calls `reload` when an agent in the browser changed something, so that the person who watches sees it. Call it in an
 * injection context.
 */
export const onAgentChange = (reload: () => void) => {
  const document = inject(DOCUMENT);
  document.addEventListener(AGENT_CHANGE, reload);
  inject(DestroyRef).onDestroy(() => document.removeEventListener(AGENT_CHANGE, reload));
};
