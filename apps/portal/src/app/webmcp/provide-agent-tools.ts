import { DOCUMENT, EnvironmentInjector, inject, provideEnvironmentInitializer } from '@angular/core';

declare const PORTAL_WEBMCP_ORIGIN_TRIAL_TOKEN: string;

/**
 * Offers the tools of the MCP server to an AI agent in the browser (WebMCP) while someone is signed in. Browsers
 * without WebMCP load nothing.
 */
export const provideAgentTools = () =>
  provideEnvironmentInitializer(() => {
    const document = inject(DOCUMENT);
    const injector = inject(EnvironmentInjector);
    joinOriginTrial(document);
    if (!supportsWebMcp(document)) return;
    void import('./agent-tools.service').then(({ AgentTools }) => {
      if (!injector.destroyed) injector.get(AgentTools);
    });
  });

/** Chrome enables WebMCP per origin while it is a trial. The token only works on the origin it was issued for. */
const joinOriginTrial = (document: Document) => {
  const token = typeof PORTAL_WEBMCP_ORIGIN_TRIAL_TOKEN === 'undefined' ? '' : PORTAL_WEBMCP_ORIGIN_TRIAL_TOKEN;
  if (!token) return;
  const meta = document.createElement('meta');
  meta.httpEquiv = 'origin-trial';
  meta.content = token;
  document.head.append(meta);
};

const supportsWebMcp = (document: Document) =>
  'modelContext' in document || (!!document.defaultView && 'modelContext' in document.defaultView.navigator);
