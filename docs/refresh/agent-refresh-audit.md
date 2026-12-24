# Agent refresh audit

This document records the current Dash code for agent-managed data refresh.
The audit started from `main` after merge `5f653d3` (revert #232).
That revert removes the refresh controls, the workspace source scope, and the refresh authorization from #229, #230, and #231.
This document now records the workspace source scope from ADR 0031.
Later phases can reuse the modules in this document.
The product change for workspace source scope lives in ADR 0031. ADR 0030 assumes that scope.

## 1. Connections and adapters

### Registry and interface

`packages/core/src/adapter.ts` defines `DATA_SOURCE_KINDS` and `DataAdapter`.
The interface has four methods: `testConnection`, `introspectSchema`, `query`, and `close`.
The interface has no method for a table row count, a watermark, a checksum, or a change signal.

`packages/web/src/server/adapters/registry.ts` builds one adapter for each kind.
`getAdapter` keeps an in-process map.
The map key contains the workspace id and the data source id.
The map value has a JSON fingerprint of the connection config and the adapter instance.
A config change closes the old adapter and opens a new one.

`packages/web/src/server/services/query.ts` loads the decrypted config, then calls the registry.
`schemaForDataSource` calls `introspectSchema`.
`queryDataSource` calls `query`.
A Cypher `statement` is valid only for a Neo4j source.

`packages/core/src/query.ts` normalizes a structured query.
The default `limit` is 1000.
The maximum `limit` is 10000.
The query shape has `resource`, `columns`, `filters`, `orderBy`, `limit`, and `offset`.
The query shape has no aggregate function such as `COUNT` or `MAX`.

### Schema metadata

Each adapter implements `introspectSchema` and returns `AdapterSchema`.
That object has `kind` and `resources`.
Each resource has `name`, optional `namespace`, `kind`, and `columns`.
Each column has `name`, `type`, and `nullable`.
`AdapterSchema.truncated` is true when the engine has more resources than the list includes.

SQL adapters read catalog tables.
Postgres uses `INTROSPECT_SQL` in `packages/postgres-adapter/src/sql.ts`.
That query reads `information_schema.columns` and `information_schema.tables`.
BigQuery reads `INFORMATION_SCHEMA.COLUMNS` in `packages/bigquery-adapter/src/sql.ts`.

Document stores infer columns from a sample.
MongoDB lists at most 200 collections in `packages/mongodb-adapter/src/adapter.ts`.
It samples 50 documents for each collection.
Elasticsearch lists at most 200 resources in `packages/elasticsearch-adapter/src/adapter.ts`.

The HTTP route `GET /api/data-sources/:id/schema` returns this schema.
The MCP tools `get_schema` and `describe_sources` return the same schema.

A later schema hash can start from `AdapterSchema`.
The hash must record that MongoDB and similar kinds infer columns from a sample.
The hash must also record `truncated` when the adapter sets that flag.

### Row counts, watermarks, checksums, and change signals

No adapter exposes a dedicated count, watermark, checksum, or provider change signal through `DataAdapter`.

`AdapterQueryResult.rowCount` is the number of rows in the returned page.
It is not the table size.
Many adapters set `truncated` when the page length equals the limit.
That flag does not give a full count.

A caller can read a timestamp column with a structured query when that column exists.
The query can set `orderBy` and `limit`.
That path is a row read.
It is not a `max(updated_at)` API.

Neo4j accepts a read-only Cypher `statement` on `query_data`.
That path can compute a count or a maximum when the caller writes the Cypher.
Other kinds reject `statement`.

Stripe reads `customers`, `charges`, `invoices`, and `subscriptions` (`packages/stripe-adapter/README.md`).
The adapter does not read Stripe event objects.
Dash has no webhook intake for a warehouse or for Stripe.

Seed writers in `packages/seed` run `COUNT(*)` to check a write.
Those writers are not part of `DataAdapter`.

### Credential storage and encryption

`packages/web/src/server/db.ts` stores a data source in the `data_sources` collection.
`DataSourceDoc` has `_id`, `name`, `kind`, `description`, `configEncrypted`, `createdBy`, `createdAt`, `updatedAt`, and optional `workspaceId`.
A stored `workspaceId` owns the source. An older document with no `workspaceId` belongs to `personal:` plus `createdBy`.

`packages/web/src/server/services/data-sources.ts` encrypts the full `ConnectionConfig` with `encryptJson`.
`packages/web/src/server/crypto.ts` uses AES-256-GCM.
The key is a SHA-256 digest of `dash-aes:` plus `DASH_SECRET`.
The payload format is `v1.<iv>.<tag>.<ciphertext>`.

The public record returns `summary` only.
The summary omits the password, the token, the private key, and the wallet text.
`getDataSourceConfig` decrypts the config for a query or a connection test.

ADR 0003 records this encryption rule.
ADR 0007 records that app state lives in MongoDB. The encrypted source config is part of that state.

## 2. Ingestion and refresh today

Dash has two data paths.

### Live query

A live chart, a live table, and a live KPI store `dataSourceId` and `query` on the widget.
`packages/web/src/components/WidgetCard.tsx` posts that query to `/api/data-sources/:id/query` when the widget has no snapshot.
`packages/web/src/server/services/dashboard-view.ts` runs the same query for MCP Apps.
The dashboard page does not keep a copy of the live rows.

`POST /api/data-sources/:id/query` and MCP `query_data` also run a live query.
The default page is 1000 rows.
The maximum page is 10000 rows.

### Materialized dataset

A merged dataset stores rows in MongoDB.
`importMergedDataset` in `packages/web/src/server/services/datasets.ts` writes the dataset record, then writes row groups of 200 rows.
The row cap is 100000 (`MAX_MERGED_DATASET_ROWS` in `packages/core/src/dataset.ts`).
A dataset read uses the stored rows.
A dataset read does not query the source again.

The Datasets page builder (`packages/web/src/server/services/dataset-build.ts`) and MCP `run_merge` both call this import.
`POST /api/datasets/import` also writes a static snapshot from a payload.
That HTTP import can omit a spec.

There is no refresh job, no refresh route, and no refresh MCP tool on current `main`.

### Merge engines

`@dash/merge` reads source rows through the adapters.
`packages/merge/src/source-read.ts` pages 1000 rows at a time.
The source cap and the output cap are 100000 rows.

The in-memory engine joins or stacks those rows.
The DuckDB engine loads the same rows into a process-local DuckDB instance (ADR 0028).
DuckDB does not read a warehouse.
`auto` uses DuckDB when the input has more than 10000 rows.
A host that cannot load DuckDB uses the in-memory engine and sets `engineFallback`.

Merge proposals stay in process memory (`createMemoryProposals` in `packages/web/src/merge/services.ts`).
A container sleep or a deploy drops those proposals.

### Export

`@dash/export` writes a saved dataset to a destination.
`exportWorkspaceDataset` in `packages/web/src/server/services/dataset-export.ts` loads the stored rows and writes them.
The workspace stores the preferred destination on the workspace document.
Export is a write of the current snapshot.
Export does not refresh the snapshot.

### Cache

Dash does not cache query rows or dataset rows in a separate store.
The adapter registry caches live adapter connections.
JSON API responses send `Cache-Control: no-store`.
TanStack Query in the browser can keep a widget result until the page reloads.
That browser cache is not a server snapshot.

## 3. Datasets, charts, and dashboards

### Dataset model

`DatasetRecord` in `packages/core/src/dataset.ts` describes a stored dataset.
The record has `workspaceId`, `name`, `schema`, `rowCount`, `truncated`, `provenance`, `visibility`, and `canManage`.
The record has no rows.
`origin` is `"merged"` only.

`DatasetDoc` in `packages/web/src/server/db.ts` stores the same facts in the `datasets` collection.
`DatasetRowChunkDoc` stores row groups in the `dataset_rows` collection.
Each group has `datasetId`, `workspaceId`, `index`, and `rows`.

`provenance.sources` lists each source id, name, kind, and resource at import time.
`provenance.spec` stores the merge spec when the import has one.
`provenance.prompt` stores optional user text.
The dataset has no `auto_refresh_on_source_update` field.
The dataset has no last-refresh time and no source watermark.

Visibility kinds are `workspace`, `organization`, and `people` (ADR 0022).
`listDatasets` returns datasets that the viewer can see. The list also returns shared datasets from other workspaces.

### Chart and dashboard model

`Dashboard` in `packages/core/src/dashboard.ts` belongs to one workspace.
A widget is a `QueryWidget` or a `SnapshotWidget`.

A query widget stores `dataSourceId` and `query`.
A snapshot widget stores `snapshot.rows` and `snapshot.savedAt`.
A snapshot holds 1 to 1000 rows (ADR 0015).
A snapshot does not refresh.

No widget field stores a dataset id.
Charts do not read `datasets` or `dataset_rows`.
A later snapshot of a dataset for a chart needs a new widget form or a new read path.

### Live reads

These reads are live today:

- Dashboard query widgets in `WidgetCard.tsx`
- MCP Apps views in `dashboard-view.ts` for each widget that has no snapshot
- `POST /api/data-sources/:id/query`
- MCP `query_data`
- Merge preview, join-key sample, and dataset builder preview

These reads use stored rows:

- Dataset details and `GET /api/datasets/:id/rows`
- Dataset export
- Snapshot widgets

A later refresh design must decide which live chart reads move to a dataset snapshot.

## 4. AI and MCP integrations

### MCP server

`packages/web/src/routes/mcp.ts` serves `/mcp`.
The route calls `requireWorkspace` with the `mcp` scope.
`packages/web/src/server/mcp.ts` builds the tool list for that request.

Read tools:

- `list_data_sources`
- `get_schema`
- `query_data`
- `list_dashboards`
- `get_dashboard`

Write tools, when the caller has `write` and is not a viewer:

- `create_dashboard`
- `add_chart_widget`

MCP Apps tools in `packages/web/src/server/mcp-apps.ts`:

- `show_dashboard`
- `show_widget`

Merge tools in `packages/web/src/merge/register-tools.ts`:

- `describe_sources`
- `suggest_join_keys`
- `propose_merge`
- `run_merge` (write only)
- `export_dataset` (write only)

The request body cap is 1 MiB.
The tool input element cap is 10000.

### Agent contract

`docs/agents/merge-tools.md` is the merge tool reference.
Each merge tool has an input schema.
A success result is JSON.
An error result is JSON with `ok` false, a stable `code`, and `message`.
`packages/web/src/merge/tools.ts` defines `ToolFailure` with that shape.
`packages/web/src/merge/register-tools.ts` returns that object as text and as `structuredContent`.

Dashboard MCP tools in `mcp.ts` return JSON text.
A dashboard error uses `isError` and a short text message.
Those tools do not use the `{ok:false, code, message}` object.

REST errors use `{ error: { message, code } }` in `packages/web/src/server/http.ts`.

The repository has no OpenAPI document.
REST routes exist as TanStack Start handlers under `packages/web/src/routes/api/`.
A later REST equivalent of the Data Manager tools must add that document or generate it.

### Platform inference

The product does not call an AI or LLM provider.
The privacy policy in `packages/site/src/app/privacy-policy/page.tsx` states that fact.
The merge engine runs in the application.
Dash stores an optional prompt on the dataset.
Dash does not send that prompt to a model.
The user agent reasons. Dash does not call a model.
This matches the plan for zero platform-funded inference on a routine refresh.

## 5. Auth and permissions

### Sessions and tokens

`packages/web/src/server/auth.ts` resolves a bearer token or the `dash_session` cookie.
A session lasts 30 days (`SESSION_TTL_MS` in `packages/web/src/server/http.ts`).
The cookie is `HttpOnly` and `SameSite=Lax`.
Dash stores the SHA-256 of the session token.

An API token starts with `dash_live_`.
Dash stores the SHA-256 of the token.
Scopes are `read`, `write`, and `mcp` (`packages/core/src/auth.ts`).
A token binds to one workspace.
A token cannot select a different workspace (`requireWorkspace` in `packages/web/src/server/guard.ts`).

OAuth agents use the same `api_tokens` collection with `kind: "oauth"` (ADR 0014).
An OAuth access token works only at `/mcp`.
A static agent token with the `mcp` scope also works at `/mcp`.

API users hold `read` and `write` only.
MCP access belongs on the Agents page.

Token create and revoke need a browser session (ADR 0003).
Dataset visibility changes need a browser session.

### Workspaces, orgs, and roles

One Dash instance serves one organization (ADR 0009).
Organization roles are `admin` and `member`.
A workspace role is `owner`, `editor`, or `viewer`.

`canManage` is true for the owner of a personal workspace.
`canManage` is true for an organization admin on a shared workspace.
See `toWorkspace` in `packages/web/src/server/services/workspaces.ts`.

A viewer can read.
A write scope on a viewer workspace returns 403.
Only an organization admin can add, change, or remove a data source.
Those source routes use `requireWorkspace`. Each list and read uses the current workspace.

### Isolation after workspace source scope

Dashboards stay in one workspace.
`getDashboard` and `listDashboards` filter on `workspaceId`.

Datasets stay in one owner workspace, with the visibility rules in ADR 0022.
Dataset routes use `requireWorkspace`.

Data sources belong to one workspace. See [ADR 0031](../adr/0031-data-source-workspaces.md).
`listDataSources` returns the sources that the current workspace can use.
`getDataSource` finds a source by id and then checks that workspace.
A stored `workspaceId` owns the source.
An older source with no `workspaceId` belongs to the creator personal workspace.
The sample workspace can read a source that the sample record names.
A source with no owner stays hidden from a token.

MCP `list_data_sources`, `get_schema`, `query_data`, and `describe_sources` use the same workspace list.
A live widget query uses the source id on the widget and the dashboard workspace.
The query route checks that workspace on the source.

ADR 0009 states that workspace privacy protects dashboards.
ADR 0031 replaces the ADR 0009 statement that data sources remain available throughout the organization.

## 6. Jobs and scheduling

Dash has no job queue, no refresh worker, and no in-process scheduler for datasets.

The sample-data run in `packages/web/src/server/services/dev-seed.ts` starts work after the HTTP request returns.
That run uses `setInterval` for a heartbeat.
The run state lives in the `settings` collection.
A container sleep stops that in-process work.

`.github/workflows/neo4j-demo-keepalive.yml` runs on a daily cron.
That workflow keeps a Neo4j demo database awake.
It does not refresh a Dash dataset.

OAuth codes use a MongoDB TTL index.
That index deletes old codes.
It is not a job runner.

### Host constraints

`wrangler.jsonc` deploys one Worker and one container class `DashContainer`.
`max_instances` is 1.
The instance type is `basic`.
The Worker proxies each request to the container (`packages/container-worker/src/index.ts`).
`sleepAfter` is `"1h"`.
The Durable Object storage backend is SQLite.
That SQLite store is not the application database (ADR 0007).

`.github/workflows/deploy-demo.yml` runs `pnpm exec wrangler deploy` on each push to `main`.
A deploy replaces the container image.
Container disk is empty after a sleep or a deploy.
Process memory, adapter pools, merge proposals, and any in-process timer do not survive that event.

A later scheduler cannot rely on one Node process that stays awake.
A later job record must live in MongoDB.
A later worker must resume after a sleep or a deploy.

The instance type `basic` has 1 GiB of memory (ADR 0006).
DuckDB uses a 256MB memory limit and a 1GB spill limit.
A refresh that re-runs a large merge must stay inside those limits.

## 7. Cache and storage

### MongoDB

`MONGODB_URI` is required.
`packages/web/src/server/db.ts` opens the application database and creates indexes.

Application collections:

- `users`
- `sessions`
- `api_tokens`
- `api_users`
- `oauth_clients`
- `oauth_codes`
- `invitations`
- `settings`
- `data_sources`
- `dashboards`
- `datasets`
- `dataset_rows`
- `workspaces`

The website on `dev.dash.io` uses a separate MongoDB URI (`DASH_CLOUD_MONGODB_URI`) for Dash Cloud accounts.
That database is not the app warehouse store.

### Postgres

Dash uses Postgres as a customer warehouse through `@dash/adapter-postgres`.
The test cluster listens on `127.0.0.1:54329`.
The application does not store Dash records in Postgres.

### File and blob storage

The application has no object store, no GridFS bucket, and no upload path for dataset files.
DuckDB can spill to a temporary directory on the container disk.
That spill is local and temporary.
Snapshot widget rows live inside the dashboard document.
Dataset rows live in `dataset_rows`.

## 8. Reuse map

Each later phase can extend the modules below.
Each gap is a fact from the current code.

### Deterministic schema hash

Reuse `introspectSchema`, `AdapterSchema`, and `schemaForDataSource`.
Gap: MongoDB and similar kinds infer columns from a sample.
Gap: some adapters set `truncated` on the schema list.
Risk: a hash of a sample can change when the sample changes and the table does not.

### Source to dataset to chart to dashboard map

Reuse `DatasetDoc.sources`, `provenance.spec`, dashboard `workspaceId`, and widget `dataSourceId`.
Gap: a widget does not store a dataset id.
Gap: a live widget points at a source, not at a dataset.
Risk: a source change does not name the charts that read that source through a dataset, because that link does not exist.

### Change detection

Reuse structured `query`, Neo4j Cypher, and schema introspection.
Gap: `DataAdapter` has no count, watermark, checksum, or change-signal method.
Gap: Stripe does not expose events.
Gap: a page `rowCount` is not a table count.
Risk: a full table read for a checksum can hit the 10000 row query cap and the 100000 row merge cap.

### `auto_refresh_on_source_update`

Reuse the dataset record and the dataset write path.
Gap: the field does not exist.
Gap: a live chart does not read a dataset snapshot.
Risk: a flag on the dataset does not change a live widget until charts read snapshots.

### Scoped agent credentials

Reuse API tokens, OAuth agents, scopes `read` / `write` / `mcp`, workspace bind, revoke, and expiry.
Gap: there is no refresh scope and no per-dataset grant.
Gap: a token with `read` can query each source in its workspace.
Risk: a later refresh credential must stay narrower than the current source read path.

### Versioned Data Manager system prompt

Reuse `docs/agents/merge-tools.md` as the agent contract pattern.
Gap: Dash does not store or serve a Data Manager system prompt.
The user agent holds its own prompt.

### MCP tools and REST equivalent

Reuse `mcp.ts`, `register-tools.ts`, Zod input schemas, and the `{ok:false, code, message}` merge error shape.
Gap: dashboard MCP tools use a different error shape.
Gap: there is no OpenAPI document.
Gap: refresh tools from #229–#231 are not on `main`.

### Timezone-aware schedules and a platform scheduler fallback

Reuse MongoDB for durable records.
Gap: Dash has no schedule object and no timezone field on a dataset.
Gap: the container sleeps after 1 hour of idle time.
Risk: an in-process timer stops when the container sleeps.

### Idempotent jobs, dedupe, concurrency, rate limits, and backoff

Reuse `max_instances` 1 as a simple concurrency fact.
Reuse merge quality, the fan-out guard, and the row caps.
Gap: there is no job collection, no claim, and no retry record.
Gap: merge proposals live in process memory.
Risk: a deploy can drop in-flight work that is not in MongoDB.

### Audit log

Reuse `createdBy`, `createdAt`, and token `lastUsedAt` as small traces.
Gap: Dash has no append-only audit collection for refresh or source reads.

### Refresh management page

Reuse the Datasets page, the dataset details page, and the Agents page as UI patterns.
Gap: there is no refresh page on current `main`.

### Workspace isolation

Reuse dashboard workspace filters, dataset visibility, token workspace bind, `requireWorkspace`, and the source owner rules in ADR 0031.
Source routes call `requireWorkspace`.
List, schema, query, merge, export preference, and live widgets use the current workspace.

### Cost assessment

Reuse the fact that Dash pays for no model call.
A refresh cost is warehouse query cost, merge CPU, MongoDB storage, and container time.
Gap: Dash does not record query cost or row-scan cost.

## Current baseline

`main` after this change has no refresh control module, no refresh job routes, and no refresh MCP tools.
Data sources store an optional workspace owner field in `DataSourceDoc`.
Datasets remain snapshots of a merge or an import.
Live charts still query a source on each render.
The adapter contract remains `testConnection`, `introspectSchema`, `query`, and `close`.
