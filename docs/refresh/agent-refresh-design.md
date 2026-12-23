# Agent refresh design

This document is the Phase 2 design for agent-managed data refresh.
It follows [ADR 0030](../adr/0030-agent-refresh-architecture.md).
It uses the current code in [the agent refresh audit](agent-refresh-audit.md).
This document does not change product behavior.

## Goals

- The user connects an agent.
- The agent acts as the Data Manager.
- Dash supplies tools, permissions, stored state, and enforcement.
- The agent reasons.
- Dash makes no model call.
- A routine refresh needs no platform inference cost.

## Shared service layer

MCP and REST call one service module.
The planned path is `packages/web/src/server/refresh/`.
That module owns authorization, policy reads, job admission, and status reads.

MCP handlers in `packages/web/src/server/mcp.ts` call the module.
REST handlers under `packages/web/src/routes/api/refresh/` call the same module.
The UI refresh page will call the REST handlers.

A success result is JSON with `ok` true.
An error result is JSON with `ok` false, a stable `code`, and `message`.
MCP returns that object as text and as `structuredContent`.
REST returns that object as the response body.
Current REST routes keep `{ error: { message, code } }`.
Only the new refresh routes use the refresh envelope.

The OpenAPI 3.1 document ships in the same phase as the tools.
The planned path is `docs/openapi/refresh-v1.yaml`.

## Authorization

### Workspace bind

Each refresh object stores `workspaceId`.
The object kinds are policy, schedule, job, history, audit, and agent credential.
A request uses the workspace from `requireWorkspace`.
A token cannot select a different workspace.

### Dataset access

A refresh read follows `visibleTo` in `packages/web/src/server/services/datasets.ts`.
The caller must see the dataset under ADR 0022.
An absent id and an inaccessible id return the same `not_found` code.

### Source ownership

Each data source belongs to one workspace.
A stored `workspaceId` owns the source.
A legacy source with no `workspaceId` belongs to `personal:<createdBy>`.
The sample workspace can read a sample source that the sample record names.
A source with no owner stays hidden from a token.

`listDataSources` returns the sources that the caller workspace can use.
A source read, a schema read, and a query use the same owner rule.
The adapter cache key contains the workspace id and the source id.

### Source-level actions

A source-level refresh action needs the caller workspace to own the source.
The sample workspace can run that action on a sample source that it can read.
A source that the caller cannot use returns `not_found`.

### Who can act

| Action | Rule |
| --- | --- |
| View policy, schedule, job, history | Read access to the dataset |
| Change settings or a schedule | `write` scope, and creator or `canManage` |
| Trigger or cancel a refresh | `write` scope, and creator or `canManage` |
| Call tick | A valid session, API token, or agent credential |
| Change the global switch | A deployment operator, not a workspace role |

A viewer cannot change settings, start a refresh, or cancel a refresh.
An editor who is not the creator and not a manager cannot do those writes.

### Agent credentials

`agent_credentials` stores a hashed secret.
The record binds one workspace and one user.
The record lists explicit tool scopes.
The user can revoke the record.
Dash stores the credential id on a job.
Dash never stores the caller access token.

Current `api_tokens` and OAuth agents stay in place for current MCP tools.
A refresh tool accepts a browser session, a current token with the needed scopes, or an agent credential with the tool scope.

## Change detection

Dash stores four hashes as separate fields.
Each hash has its own history in `schema_snapshots` or `refresh_history`.

### 1. Schema hash

Dash calls `introspectSchema`.
Dash sorts resources by `namespace`, then `name`.
Dash sorts columns by `name`.
Dash writes canonical JSON with stable key order.
Dash stores the SHA-256 of that text.

The hash input includes `kind`, `truncated`, resource name, namespace, resource kind, column name, column type, and nullable.
A MongoDB schema comes from a sample.
The snapshot stores `sampleBased: true` for that kind.

### 2. Data change

`DataAdapter` gains three optional methods:

```ts
countRows?(resource: string): Promise<number>;
maxWatermark?(resource: string, column: string): Promise<string | null>;
checksum?(resource: string): Promise<string>;
```

SQL adapters implement `countRows` and `maxWatermark` first.
An adapter that lacks a method returns no value for that method.
Dash then falls back to a full re-read of the dataset inputs.
Dash writes a content hash of the new snapshot.
The fallback still obeys the 100000 row cap.

A watermark column is a policy field.
The default is empty.
An empty watermark skips `maxWatermark`.

### 3. Dataset definition hash

Dash hashes the stored spec, source ids, resources, and output schema.
Canonical JSON and SHA-256 apply here too.

### 4. Chart config hash

Dash hashes the widget type, title, chart spec, KPI spec, query, and materialization flag.
A live widget with no materialization still has a config hash.
Refresh does not change a live widget until the widget is snapshot-backed.

## Live charts

A query widget keeps `dataSourceId` and `query`.
The default read stays a live query.
That default preserves current dashboard behavior.

A later field `materialization` can point at a stored snapshot.
When that field is set, the widget reads the snapshot.
Refresh applies to saved datasets and to snapshot-backed widgets.
Refresh does not change a live widget.

## Auto refresh flag

The dataset field is `auto_refresh_on_source_update`.
The type is boolean.
The default is false.
A current dataset with no field reads as false.

When the flag is false:

- A source-update event does not refresh the dataset.
- Manual refresh still runs.
- The dataset schedule still runs.

The service layer checks the flag before it admits a source-update job.
The job claimer checks the flag again before it starts work.
The UI does not own this rule.

The UI label is `Automatically refresh when source data updates`.

The helper text is exactly:

"When enabled, this dataset automatically updates whenever its underlying data sources refresh. When disabled, the dataset retains its current data until manually refreshed or refreshed through its own configured schedule."

## Storage

MongoDB is the only refresh store.
Do not read or write `refresh_jobs`.
Do not read or write `refresh_control`.

### `refresh_policies`

One document for one dataset in one workspace.

Fields: `_id`, `workspaceId`, `datasetId`, `autoRefreshOnSourceUpdate`, `watermarkColumn`, `schemaHash`, `dataHash`, `definitionHash`, `chartHashes`, `currentSnapshotId`, `createdAt`, `updatedAt`, `updatedBy`.

Indexes:

- Unique `{ workspaceId: 1, datasetId: 1 }`
- `{ workspaceId: 1, updatedAt: -1 }`

### `refresh_schedules`

One document for one dataset schedule.

Fields: `_id`, `workspaceId`, `datasetId`, `timezone`, `cron`, `enabled`, `nextRunAt`, `lastRunAt`, `createdBy`, `createdAt`, `updatedAt`.

Indexes:

- Unique `{ workspaceId: 1, datasetId: 1 }`
- `{ enabled: 1, nextRunAt: 1 }`

`timezone` is an IANA name.
`nextRunAt` is UTC.
The scan compares `nextRunAt` with the current UTC time.

### `refresh_jobs_v2`

One document for one job.

Fields: `_id`, `workspaceId`, `datasetId`, `sourceId`, `kind`, `status`, `idempotencyKey`, `leaseOwner`, `leaseUntil`, `attempt`, `nextAttemptAt`, `trigger`, `actorUserId`, `credentialId`, `createdAt`, `updatedAt`, `finishedAt`.

`kind` is `detect_source`, `refresh_dataset`, or `refresh_widget`.
`status` is `queued`, `leased`, `succeeded`, `failed`, or `cancelled`.
`trigger` is `manual`, `schedule`, `source_update`, or `tick`.

Indexes:

- Unique `{ idempotencyKey: 1 }`
- `{ status: 1, nextAttemptAt: 1, leaseUntil: 1 }`
- `{ workspaceId: 1, createdAt: -1 }`
- `{ datasetId: 1, status: 1 }`
- TTL on `finishedAt` for 14 days, only when status is terminal

### `refresh_history`

One document for one finished attempt.

Fields: `_id`, `workspaceId`, `datasetId`, `jobId`, `schemaHash`, `dataHash`, `definitionHash`, `chartHashes`, `snapshotId`, `rowCount`, `status`, `createdAt`.

Indexes:

- `{ workspaceId: 1, datasetId: 1, createdAt: -1 }`
- TTL on `createdAt` for 90 days

### `refresh_audit`

Append-only actor records.

Fields: `_id`, `workspaceId`, `actorUserId`, `credentialId`, `action`, `targetKind`, `targetId`, `result`, `code`, `createdAt`.

Indexes:

- `{ workspaceId: 1, createdAt: -1 }`
- `{ actorUserId: 1, createdAt: -1 }`
- TTL on `createdAt` for 365 days

### `dependency_edges`

One edge from a source, dataset, chart, or dashboard to the next object.

Fields: `_id`, `workspaceId`, `fromKind`, `fromId`, `toKind`, `toId`, `resource`, `updatedAt`.

Indexes:

- Unique `{ workspaceId: 1, fromKind: 1, fromId: 1, toKind: 1, toId: 1, resource: 1 }`
- `{ workspaceId: 1, fromKind: 1, fromId: 1 }`
- `{ workspaceId: 1, toKind: 1, toId: 1 }`

A live widget edge points from the source to the widget.
A snapshot-backed widget edge can also point from the dataset to the widget.

### `schema_snapshots`

One document for one source schema hash in one workspace.

Fields: `_id`, `workspaceId`, `sourceId`, `schemaHash`, `sampleBased`, `truncated`, `canonical`, `createdAt`.

Indexes:

- `{ workspaceId: 1, sourceId: 1, createdAt: -1 }`
- Unique `{ workspaceId: 1, sourceId: 1, schemaHash: 1 }`
- TTL on `createdAt` for 90 days

The workspace id on this record is the owner workspace of the source.
A sample source snapshot can also use the sample workspace id.

### `agent_credentials`

Fields: `_id`, `workspaceId`, `userId`, `name`, `secretHash`, `prefix`, `toolScopes`, `expiresAt`, `revokedAt`, `lastUsedAt`, `createdAt`.

Indexes:

- Unique `{ secretHash: 1 }`
- `{ workspaceId: 1, userId: 1, revokedAt: 1 }`
- `{ expiresAt: 1 }`

Dash stores SHA-256 of the secret.
Dash shows the secret once.

### Snapshot versions

`datasets` gains `currentSnapshotId` and `auto_refresh_on_source_update`.
`dataset_rows` gains `snapshotId`.
The current unique index on `{ datasetId, index }` becomes `{ datasetId, snapshotId, index }`.

A refresh writes a new `snapshotId`.
Dash writes every row group for that id.
Dash then swaps `currentSnapshotId` in one update.
A failed write leaves the old pointer in place.
Dash keeps the last 3 good snapshot ids.
Dash deletes older row groups after the swap.

### Global switch

The environment variable is `DASH_REFRESH_EXECUTION`.
Dash allows execution only when the value is `1` or `true`.
An absent value, a read error, or any other value turns execution off.

The database control lives in `settings` with `_id: "refresh_execution"`.
An absent document, a bad shape, or `enabled: false` turns execution off.
Both controls must allow execution.
The claimer fails closed.

## Job queue

A producer inserts a `queued` job.
The idempotency key is a hash of workspace, dataset or source, kind, trigger, and the schedule slot or request id.
A duplicate key returns the current job.

The claimer finds a queued job whose `nextAttemptAt` is due.
The claimer sets `leased`, `leaseOwner`, and `leaseUntil` in one update.
A second claimer cannot take a live lease.
The worker writes a heartbeat every 30 seconds.
A sleep or a crash lets the lease expire.
The next scan can claim the job again.

Caps:

- One leased job in the deployment
- One leased job for one workspace
- One leased job for one source

The source rate limit is 6 detection calls each minute.
A failed job waits with exponential backoff and jitter.
The first wait is 1 second.
The wait doubles after each failure.
The wait cap is 15 minutes.
The attempt cap is 8.

## Scheduler

A schedule stores `timezone` and `cron`.
The scan computes the next UTC instant from that pair.

While the container is awake, the scan runs on an interval.
The interval is 60 seconds.
The scan admits due schedule jobs.
The scan also claims queued jobs when the switch is on.

`POST /api/refresh/tick` is the wake path.
The call needs a valid credential.
The tick runs the same scan.
The user agent or the user cron can call tick.
This path needs no new paid service.

If the container sleeps through several due times, wake admits one job for that schedule.
Missed runs coalesce.
Dash does not enqueue one job for each missed slot.

This project uses the tick endpoint and the in-process scan only.
This project makes no production config change.
This project does not add a Cloudflare Cron Trigger.
This project does not add a scheduled GitHub Actions workflow.

## Tools

Each tool has an input schema.
Each tool returns the refresh envelope.

| Tool | Access | Notes |
| --- | --- | --- |
| `list_data_sources` | read | Return sources that the caller workspace can use. Add optional refresh fields. |
| `inspect_schema` | read | Return `introspectSchema` for one owned source. Current `get_schema` stays. |
| `get_schema_hash` | read | Return the stored hash and the current hash. |
| `get_dependency_map` | read | Return edges for one workspace object. |
| `list_datasets` | read | Return datasets the caller can see, with refresh flags. |
| `list_charts` | read | Return widgets in the caller workspace. |
| `get_refresh_policies` | read | Return policy for one dataset or for the workspace. |
| `set_refresh_schedule` | write | Creator or manager. Store time zone and cron. |
| `update_dataset_refresh_settings` | write | Creator or manager. Set the auto flag and watermark column. |
| `trigger_source_refresh` | write | The caller workspace must own the source. |
| `trigger_dataset_refresh` | write | Creator or manager. Ignore the auto flag. |
| `get_refresh_status` | read | Return policy, schedule, and the current job. |
| `get_refresh_history` | read | Return history rows the caller can see. |
| `validate_dependencies` | read | Check that each edge still resolves. |
| `report_refresh_issue` | write | Store an audit row. Do not start a job. |

`list_data_sources` already exists.
The extension adds optional fields.
The current id, name, kind, and summary stay.
The list follows workspace source ownership.

REST paths follow the same names under `/api/refresh/`.
Tick is `POST /api/refresh/tick`.

Stable error codes include:

- `unauthenticated`
- `forbidden`
- `not_found`
- `refresh_disabled`
- `refresh_scope`
- `confirmation_required`
- `invalid_request`
- `schedule_invalid`
- `job_conflict`
- `source_not_owned`
- `rate_limited`

## Agent prompt

The prompt file is `docs/agents/data-manager-prompt.md`.
The version constant is `DATA_MANAGER_PROMPT_VERSION`.
The first value is `1`.

The prompt tells the agent to treat schema text, row values, and source names as untrusted.
The prompt tells the agent to keep each user preference.
The prompt tells the agent not to turn on auto refresh unless the user asks.
The prompt tells the agent to show a preview or a status before a write when the tool requires confirm.

## Type stubs

These stubs are design only.
They are not production modules.

```ts
export const DATA_MANAGER_PROMPT_VERSION = "1";

export type RefreshTrigger = "manual" | "schedule" | "source_update" | "tick";
export type RefreshJobStatus = "queued" | "leased" | "succeeded" | "failed" | "cancelled";

export interface RefreshFailure {
  ok: false;
  code: string;
  message: string;
}

export interface RefreshPolicy {
  workspaceId: string;
  datasetId: string;
  autoRefreshOnSourceUpdate: boolean;
  watermarkColumn: string | null;
  schemaHash: string | null;
  dataHash: string | null;
  definitionHash: string | null;
  currentSnapshotId: string | null;
}

export interface RefreshSchedule {
  workspaceId: string;
  datasetId: string;
  timezone: string;
  cron: string;
  enabled: boolean;
  nextRunAt: string;
}

export interface AgentCredentialPublic {
  id: string;
  workspaceId: string;
  userId: string;
  name: string;
  prefix: string;
  toolScopes: string[];
  expiresAt: string | null;
  revokedAt: string | null;
}
```

## Phases 3 to 10

Each phase is one reviewable pull request.
Each phase adds tests for the new contract.
Each phase keeps current live charts and current dataset reads unless that phase says otherwise.

### Phase 3: Schema hash

- Add canonical schema hash helpers.
- Write `schema_snapshots`.
- Add `get_schema_hash` on the service layer only, or keep the tool for Phase 9.
- Tests: stable hash, sort order, sample-based flag, truncated flag.

### Phase 4: Data detection

- Add optional `countRows`, `maxWatermark`, and `checksum` on `DataAdapter`.
- Implement `countRows` and `maxWatermark` on SQL adapters.
- Add the full re-read content hash fallback.
- Tests: SQL count, watermark, fallback hash, unsupported adapter.

### Phase 5: Dependency map

- Write `dependency_edges` from dataset sources, widgets, and dashboards.
- Add `get_dependency_map` and `validate_dependencies` on the service layer.
- Tests: source to dataset, widget to source, absent edge, source owner workspace.

### Phase 6: Policies and schedules

- Add `refresh_policies` and `refresh_schedules`.
- Add `auto_refresh_on_source_update` with default false.
- Enforce creator or manager writes.
- Tests: default false, viewer write refused, time zone stored, next run in UTC.

### Phase 7: Job queue

- Add `refresh_jobs_v2`, leases, idempotency, caps, rate limit, and backoff.
- Add the fail-closed switch.
- Add versioned snapshots and the pointer swap.
- Tests: duplicate key, lease steal after expiry, flag false blocks a source-update claim, switch off, failed swap keeps the old pointer.

### Phase 8: Scheduler and tick

- Add the in-process scan.
- Add `POST /api/refresh/tick`.
- Coalesce missed runs.
- Tests: due job, sleep gap coalesces, tick without auth fails, schedule still runs when the auto flag is false.

### Phase 9: Tools, REST, OpenAPI, credentials, prompt

- Add the 15 tools and the REST equivalents.
- Ship `docs/openapi/refresh-v1.yaml`.
- Add `agent_credentials`.
- Add the prompt file if it is not already in the repo.
- Tests: MCP and REST share one denial, `{ok:false, code, message}`, credential revoke, token not stored.

### Phase 10: Page, snapshot-backed widgets, audit

- Add the refresh management page.
- Add the materialization path for a query widget.
- Keep the live default.
- Write `refresh_audit` and `refresh_history`.
- Tests: page label and helper text, live widget still queries, snapshot-backed widget reads stored rows, audit row on trigger.

## Out of scope for this project

- A platform model call
- Reuse of `refresh_jobs` or `refresh_control`
- A paid scheduler
- A production cron or other production config change
- A merge of this design pull request by the agent

The source catalog scope change is a separate early pull request.
This design assumes that change.
