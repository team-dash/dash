# ADR 0031: Data source workspace ownership

## Status

Accepted. This decision replaces the data-source rules in [ADR 0009](0009-organization-workspaces.md). This change applies the approach from pull request 230 again. [ADR 0030](0030-agent-refresh-architecture.md) assumes that each data source belongs to one workspace.

## Context

A saved data source stores a creator. Older documents do not store a workspace id. Each request selects one workspace. The request must use only the data sources for that workspace.

[ADR 0030](0030-agent-refresh-architecture.md) assumes that a stored `workspaceId` owns the source. It also assumes that a legacy source with no `workspaceId` belongs to `personal:` plus the creator id. This decision records those owner rules in the product.

## Decision

- A new data source stores the workspace id from the request.
- An older document with no workspace id belongs to the creator personal workspace. The id is `personal:` plus the creator id.
- The sample-data record can also name a source for the sample workspace. That workspace can read the source. Another workspace cannot.
- A document with no workspace id and no creator has no owner. A token cannot see it. An organization admin can see it from a browser session in that admin personal workspace. The admin can read the source or remove it.
- A list, a read, a schema read, a query, a connection test, a merge, and an export use this rule.
- A source that the caller cannot use returns the same result as a source that does not exist.
- A merge checks each source in the spec.
- The adapter cache key contains the workspace id and the source id.
- A viewer can read a source in the current workspace. A viewer cannot change a source. An editor who is not an organization admin cannot add or change a source.

## Final code

A source with no stored `workspaceId` still uses the creator personal workspace.
This project does not backfill that field.
Cooper decides any later cleanup.

## Consequences

- A person sees a source from the workspace that owns it.
- An older source appears in the creator personal workspace.
- The sample workspace also sees a source that the sample record names.
- A source with no owner stays hidden from a token.
- Later refresh work can use the owner rules that ADR 0030 assumes.
