import {
  DOCUMENT,
  EnvironmentInjector,
  Injectable,
  type WebMcpToolDescriptor,
  createEnvironmentInjector,
  declareExperimentalWebMcpTool,
  effect,
  inject,
} from '@angular/core';
import { announceAgentChange } from '@app-speed/audit/core/portal-ui';
import { PortalAuthService } from '../auth/portal-auth.service';
import { WorkspaceState } from '../workspace/workspace-state.service';
import { PortalMcp, type PortalMcpTool } from './portal-mcp.service';

/** Registers every tool of the MCP server in the browser on sign-in and removes them on sign-out. */
@Injectable({ providedIn: 'root' })
export class AgentTools {
  private readonly auth = inject(PortalAuthService);
  private readonly mcp = inject(PortalMcp);
  private readonly workspaces = inject(WorkspaceState);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(EnvironmentInjector);

  constructor() {
    effect((onCleanup) => {
      if (!this.auth.signedIn()) return;
      // Angular removes a tool together with the injector it was declared with.
      const session = createEnvironmentInjector([], this.injector, 'agent-tools');
      onCleanup(() => session.destroy());
      // The portal works without an agent, so a failure here is not worth a message.
      this.register(session).catch((error: unknown) => console.warn('Agent tools are not available.', error));
    });
  }

  private async register(session: EnvironmentInjector): Promise<void> {
    const tools = await this.mcp.listTools();
    if (session.destroyed) return;
    await Promise.all(tools.map((tool) => declareExperimentalWebMcpTool(this.describe(tool), session)));
  }

  private describe(tool: PortalMcpTool) {
    const { readOnlyHint = false, destructiveHint = false, openWorldHint = false } = tool.annotations ?? {};
    return {
      name: tool.name,
      description: tool.description ?? tool.name,
      inputSchema: tool.inputSchema as WebMcpToolDescriptor<{ type: 'object' }>['inputSchema'],
      annotations: {
        readOnlyHint,
        consequentialHint: !readOnlyHint && (destructiveHint || openWorldHint),
        // Titles and page content come from audited pages and from other people.
        untrustedContentHint: true,
      },
      execute: async (args: unknown, { signal }: { readonly signal: AbortSignal }) => {
        const answer = await this.mcp.callTool(tool.name, args, signal);
        if (!readOnlyHint) this.showChange();
        return answer;
      },
    };
  }

  /** The person who watches the page sees what the agent did. */
  private showChange(): void {
    announceAgentChange(this.document);
    void this.workspaces.refresh();
  }
}
