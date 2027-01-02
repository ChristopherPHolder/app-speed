import { Layer } from 'effect';
import { AuditMcpLive, CronAuditMcpLive } from '@app-speed/audit/core/api-runtime';
import { UserFlowMcpLive } from '@app-speed/audit/user-flow/api-runtime';
import { McpHttpLive, McpPortalHttpLive } from '@app-speed/platform/mcp';
import { WorkspaceMcpLive } from '@app-speed/workspace/api-runtime';

const instructions = `App Speed runs Lighthouse user-flow performance audits in a real browser.

- Start with get_workspaces to find workspace and project IDs. Pass projectId to audit tools to work inside a
  project; omit it for Public View, whose audits are visible to everyone.
- schedule_user_flow_audit returns immediately. Poll get_audit_status until status is COMPLETE, then call
  get_user_flow_audit_result. Give the user the returned url to open the full report. The url of a project audit only
  opens for members of that project.
- To watch a journey over time, audit it once and then repeat it with create_cron_audit. Read the development with
  get_cron_audit_series, and start with list_cron_audits when the user asks what changed or what is failing.
- share_user_flow_audit returns a link that opens a project audit without an account. Anyone with the link can see the
  results, so only share an audit when the user asks for it.
- Destructive tools need a confirm argument that matches the target's name. Ask the user first.`;

const server = {
  name: 'app-speed',
  title: 'App Speed',
  version: '1.0.0',
  websiteUrl: 'https://appspeed.dev',
  instructions,
  registrations: Layer.mergeAll(WorkspaceMcpLive, AuditMcpLive, UserFlowMcpLive, CronAuditMcpLive),
};

/**
 * Everything that App Speed offers to agents: `/mcp` for OAuth clients, enabled when `MCP_RESOURCE_URL` is
 * configured, and `/api/mcp` for the portal, which registers the same tools with WebMCP.
 */
export const McpLive = Layer.mergeAll(McpHttpLive(server), McpPortalHttpLive({ ...server, path: '/api/mcp' }));
