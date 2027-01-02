# ADR-0013: Agents can do what people can do

Status: Accepted
Date: 2027-01-02

## Context

[ADR-0007](ADR-0007-mcp-server.md) gave AI clients an MCP server. Features added later reached it at different times,
or only in part. Agents also work inside the browser now: with WebMCP, a page offers tools to the agent that is looking
at it. People want to control all of App Speed through either.

## Decision

**Everything that a person can do in the portal, an agent can do through the MCP server and through WebMCP**, with the
same permissions and the same messages. A feature is not finished before its tools are, and they belong in the same pull
request.

**One list of tools.** The portal has no tools of its own. `POST /api/mcp` serves the toolkits of the MCP server to
portal sessions. While someone is signed in, the portal reads its `tools/list`, registers every tool in the browser, and
passes calls on. So a tool that is added to the server is also available in the browser.

**The two endpoints stay separate.** `/mcp` accepts only OAuth tokens and exists only in production. `/api/mcp` accepts
only portal sessions from the origins in `CLERK_AUTHORIZED_PARTIES`. Neither accepts the token of the other. Workspace
roles and project access are checked on every call in both.

**WebMCP.** Tools are registered with Angular's `declareExperimentalWebMcpTool` and disappear on sign-out. Names,
descriptions, schemas and the `confirm` argument are those of the server. Every result is marked as untrusted content,
because titles and audited pages come from other people. Browsers without WebMCP load nothing. After a call that can
change something, the open page reloads its data, so that the person who watches sees what the agent did. Runs show "via
Browser agent" in the history.

**A test enforces the rule.** `apps/api/src/mcp/mcp.spec.ts` lists for every API endpoint the tool that covers it, or
the reason why none does. A new endpoint with neither fails.

## Consequences

- Actions that only exist in the browser, such as the builder form, downloads and trace analysis, have no tool. The
  outcome does: an agent schedules the audit and reads its result.
- WebMCP is experimental and its API has changed before. Only Angular's adapter depends on it, and the MCP server does
  not.
- Chrome enables WebMCP per origin while it is an origin trial. The owner of the domain registers the origin, and the
  token goes into the build variable `PORTAL_WEBMCP_ORIGIN_TRIAL_TOKEN`. Without it, WebMCP works for people who enabled
  it in their browser. See [the release guide](../deployment/mcp-connector.md#webmcp).
