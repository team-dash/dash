# ADR 0030: Agent refresh architecture

## Status

Proposed. This ADR is the Phase 2 design. It does not change product behavior.
The current code is in [the agent refresh audit](../refresh/agent-refresh-audit.md).
The detailed design is in [the agent refresh design](../refresh/agent-refresh-design.md).

## Context

Dash will let a user connect an agent as a Data Manager.
The agent reasons.
Dash does deterministic work only.
Dash makes no model call.

Current `main` has no refresh job, no refresh route, and no refresh MCP tool.
Datasets are snapshots.
Live charts query a source on each render.
`DataAdapter` has no count, watermark, or checksum method.
The demo host is one container.
The container sleeps after one idle hour.
A push to `main` redeploys the container.

Revert #232 removed the refresh controls from #229, #230, and #231.
This design does not restore those modules.
This design does not reuse a leftover `refresh_jobs` collection.
This design does not reuse a leftover `refresh_control` document.

The owner has not decided if the source catalog becomes workspace-scoped again.
This design keeps the catalog organization-wide.
A later catalog change must not require a rewrite of the refresh objects.

## Decision

- MCP tools and a REST API share one service layer.
- The same phase ships an OpenAPI 3.1 document for that REST API.
- A refresh error is JSON with `ok` false, a stable `code`, and `message`.
- Dash makes no model call.
- Each refresh object belongs to one workspace.
- Dataset access follows the current dataset workspace and visibility rules.
- A source-level refresh action needs a dataset in the caller workspace that uses that source.
- A read of refresh state needs read access to the dataset.
- A settings change, a schedule change, a trigger, or a cancel needs the `write` scope.
- That write also needs the dataset creator or a workspace manager (`canManage`).
- An agent credential is scoped, revocable, and bound to one workspace and one user.
- Dash never stores the caller access token.
- Change detection stores four separate hashes, in this order: schema, data, dataset definition, and chart config.
- A query widget stays live by default.
- A later materialization path can back a query widget with a stored snapshot.
- Refresh applies to a saved dataset and to a snapshot-backed widget.
- `auto_refresh_on_source_update` is a boolean.
- The default is false for each current dataset and each new dataset.
- When the flag is false, a source-update event does not refresh the dataset.
- Manual refresh and the dataset schedule still refresh that dataset.
- The service layer and the job claimer both enforce the flag.
- Refresh state lives in MongoDB.
- New collections are `refresh_policies`, `refresh_schedules`, `refresh_jobs_v2`, `refresh_history`, `refresh_audit`, `dependency_edges`, `schema_snapshots`, and `agent_credentials`.
- A snapshot uses a versioned write and an atomic pointer swap.
- Dash keeps the last N good snapshot versions.
- Jobs use a durable MongoDB queue, a lease claim, an idempotency key, and dedupe.
- Dash applies a global cap, a workspace cap, a source cap, a source rate limit, and backoff with jitter.
- A default-off switch gates all execution.
- The switch uses an environment variable and a database control.
- An absent or bad switch value fails closed.
- Schedules store a time zone.
- A due-job scan runs in the container while the container is awake.
- An authenticated tick endpoint can wake the scan.
- Missed runs coalesce into one run on wake.
- A Cloudflare Cron Trigger, or a scheduled GitHub Actions workflow, is a later option.
- That later option needs owner approval.
- The Data Manager prompt is versioned in `docs/agents/data-manager-prompt.md`.
- The prompt treats database contents and metadata as untrusted.
- The prompt never silently overrides a user preference.

## Alternatives

- A platform model that decides each refresh. Rejected. The owner requires zero platform inference.
- An in-process timer with no durable queue. Rejected. Sleep and deploy drop process memory.
- A reuse of `refresh_jobs` or `refresh_control`. Rejected. Those names belong to the reverted change.
- Workspace scope on the source catalog in this project. Rejected. That choice is still open. The refresh layer uses dataset ownership instead.
- One combined change hash. Rejected. Schema, data, dataset definition, and chart config must stay separate.
- Snapshot-backed charts as the new default. Rejected. Current widgets must keep the live query path.
- `auto_refresh_on_source_update` default true. Rejected. Current datasets never auto-refresh.
- A new paid scheduler in this project. Rejected. The tick endpoint needs no new spend.
- MCP tools with no REST equivalent. Rejected. The owner requires both in the same phase.
- Separate MCP and REST rule sets. Rejected. One service layer must enforce one rule set.

## Threat model

The design treats these risks as in scope:

- A caller acts in the wrong workspace.
- A viewer changes a schedule or starts a refresh.
- An agent credential outlives its grant.
- A stored access token leaks from a job record.
- Database text or metadata reaches the agent as if it were an instruction.
- Two workers claim the same job.
- A retry writes a second snapshot.
- A source-update event refreshes a dataset whose flag is false.
- Execution starts while the switch is off or unreadable.
- A tick call has no valid credential.
- A snapshot swap leaves a partial row set as the current version.
- Audit records omit the actor or the workspace.

The controls are workspace bind, dataset visibility, creator or manager write, hashed credentials, lease claims, idempotency keys, versioned snapshots, and a fail-closed switch.
This summary does not describe an attack path.

## Host constraints

- `wrangler.jsonc` sets `max_instances` to 1.
- The instance type is `basic` with 1 GiB of memory.
- `sleepAfter` is one hour.
- Container disk is empty after sleep or deploy.
- Job records, leases, and snapshots must live in MongoDB.
- An in-process scan stops when the container sleeps.
- The tick endpoint, or a later approved cron, must wake the container.

## Capacity and limits

| Limit | Design value |
| --- | --- |
| Container instances | 1 |
| Container memory | 1 GiB |
| Idle sleep | 1 hour |
| Global refresh jobs at one time | 1 |
| Refresh jobs for one workspace at one time | 1 |
| Refresh jobs for one source at one time | 1 |
| Source detection calls | 6 each minute for one source |
| Adapter query page | 10000 rows |
| Dataset snapshot | 100000 rows |
| DuckDB memory | 256MB |
| DuckDB spill | 1GB |
| Good snapshot versions kept | 3 |
| Job lease | 5 minutes |
| Job heartbeat | 30 seconds |
| Retry backoff | 1 second, then double, with jitter, cap 15 minutes |
| Retry count | 8 |
| Minimum schedule interval | 15 minutes |
| Completed job TTL | 14 days |
| History TTL | 90 days |
| Audit retention | 365 days |
| Schema snapshot TTL | 90 days |
| Agent credential default life | 90 days |

These values are design defaults.
A later phase can change a default when a test shows a host limit.

## Consequences

- Later phases can implement from this ADR and the design document.
- Current live charts, current dataset reads, and the organization-wide source catalog stay as they are until a later phase says otherwise.
- A catalog scope change can land later without a new refresh object model.
- Refresh stays off until an operator turns the switch on.
- The owner still decides the source catalog scope, the default time zone, and whether `trigger_source_refresh` refreshes only datasets with the auto flag.
