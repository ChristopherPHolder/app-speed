# ADR-0011: Share links for project audits

Status: Accepted
Date: 2027-01-01

## Context

Project audits are private: [ADR-0006](ADR-0006-project-audit-isolation.md) requires an account with project access for
every read. People also need to show one audit to someone without an account. Issue #222 asks for explicit, revocable
links that give read-only access to the result and report of one run.

## Decision

A project audit has at most one share link, `/shared/user-flow/:id?share=<token>`. The token is 32 random bytes and is
stored in `audit_runs.share_token`; null means not shared. It is stored in plain text so that members can copy the link
again. It gives access to nothing that is not in the same database.

- **Create and stop:** `PUT` and `DELETE /api/audits/user-flow/:id/share`. Creating is idempotent, so two members who
  share the same audit get the same link. Stopping clears the token, and sharing again creates another one, so an old
  link never works again.
- **Who can share:** workspace admins and whoever created the audit, while they have access to the project. Other
  members can see that an audit is shared and copy its link, but cannot create or end one. The API returns `canShare`
  with the audit, so the portal does not repeat this rule.
- **Who created an audit:** `audit_runs.created_by` holds the account ID of whoever scheduled the run, in the portal or
  through an AI client. It is null for guests and for earlier runs, so only admins can share earlier project audits. It
  is not a foreign key: SQLite has no accounts, and a run outlives the account that created it. No API returns it.
- **What a link shows:** the title, device, progress, results, HTML report and traces of that run. The portal sends the
  token as `x-share-token`, and only these read endpoints accept it. A wrong token gets the same 404 as an unknown audit.
- **What it does not show:** the steps of the audit, because they can contain values such as passwords that were typed
  into a form. `GET /:id/summary` exists for this reason. History, other runs, forking and sharing are not available.
  Results can still reveal what the audited page displayed, and a failed run lists its step types and selectors.
- **When it ends:** the API checks on every request that the project still exists. Runs outlive their project, so without
  this check a link would survive the deletion of its project or workspace. The link does not depend on the member who
  created it, and keeps working when they leave.

Public audits need no token: the Share button offers their normal URL.

AI clients follow the same rules ([ADR-0007](ADR-0007-mcp-server.md)). `share_user_flow_audit` returns the link,
`stop_sharing_user_flow_audit` ends it after a `confirm` with the audit title, and `get_user_flow_audit` returns the
current link and `canShare`. Sharing is announced as an open-world action, so that clients can ask the user first.

The shared page is outside the `/audits` routes. It needs no account, does not change the selected project of a member
who opens it, and asks search engines not to index it. Analytics receive route patterns only, never the token.

## Consequences

- Anyone who obtains a link can use it until sharing stops. There is no expiry and no record of who opened it.
- Apply the Postgres migration before deploying the API, and deploy the API before the portal. SQLite upgrades
  automatically from schema version 5 to 6.
