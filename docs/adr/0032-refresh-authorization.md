# ADR 0032: Refresh recipe authorization

## Status

Accepted

## Context

ADR 0030 keeps refresh off. A later change can run a refresh. That change must not start until the server records a recipe and checks the caller. A viewer, a person in another workspace, a revoked token, an imported spec, and a guessed job id must not start a refresh or widen access.

## Decision

- A builder save and an MCP `run_merge` save record a recipe. The record holds the checked spec, the schema, the guard policy, each source revision, the owner workspace, the approving user, and the audience revision.
- An HTTP import stays static. A legacy dataset with no refresh record stays static. A static dataset needs a preview and `approve_refresh_recipe` or `POST /api/datasets/:id/refresh/approve`.
- Manual refresh, cancel, and detailed status need the owner workspace, write scope, and creator or manager rights.
- REST checks the `write` scope. MCP checks the `mcp` scope and the `write` scope. The two channels stay separate.
- Sharing needs a browser session and a matching Origin or Referer. Recurring grants, webhook credentials, and restore will use the same session check when those paths exist.
- Each dataset read, page, and export rechecks the user, the workspace, and the current visibility.
- A missing id and an inaccessible id return the same `not_found` result.
- Dash rechecks the grant, the user, the workspace, each source, and the audience before a status read. A later publication must use the same check.
- Dash never stores the caller access token. It can store a token record id.
- A delete removes refresh jobs for that dataset. A visibility change raises the audience revision and stops publication. A revoked approving token pauses the recipe.
- A source change or an audience change pauses the recipe until a new approval.
- A dataset with `refresh.sensitive` true cannot refresh. This change does not decide which datasets are sensitive.
- After these checks pass, `canAdmit` still runs. The default kill switches still return `refresh_disabled`.
- User documents and source documents stay separate. A revoke can still race with a publication. Sensitive datasets stay excluded until a later change can serialize revoke and publication.

## Consequences

- Refresh still does not run.
- An authorized creator with an approved recipe still receives `refresh_disabled` while the flag or the switches stay off.
- Open decisions stay with the product owner. The decisions are the sensitive dataset list, a re-auth freshness window, and any change to manager rights.
