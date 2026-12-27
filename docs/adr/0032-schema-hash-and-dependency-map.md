# ADR 0032: Schema hash, dependency map, and change detectors

## Status

Accepted. This change implements Phase 3 of [ADR 0030](0030-agent-refresh-architecture.md).
It does not start a refresh.
It does not add a scheduler.

## Final code

Later phases added roles, jobs, and the Refresh page.
A refresh schema hash or dependency map read uses the caller workspace.
The sentence that agent credential roles stay a later phase is superseded.

## Context

ADR 0030 asks for a deterministic schema hash, a workspace dependency map, and four change detectors.
ADR 0031 scopes each data source to one workspace.
A chart write must refuse a source that the caller workspace cannot use.

## Decision

- Dash canonicalizes `introspectSchema` output and stores a SHA-256 hash in `schema_snapshots`.
- A dataset schema hash uses the stored dataset columns.
- `dependency_edges` stores source-to-dataset, live-chart-to-source, dataset-to-chart, and chart-to-dashboard edges.
- Dataset, dashboard, and source writes keep the map current.
- `rebuildDependencyEdges` reads current records and inserts missing edges.
- Four detectors report schema, data, dataset definition, and chart config change.
- SQL adapters implement optional `countRows` and `maxWatermark`.
- An adapter without those methods uses a full re-read and a content hash.
- MCP tools `inspect_schema`, `get_schema_hash`, `get_dependency_map`, and `validate_dependencies` call the shared service layer.
- REST routes and OpenAPI 3.1 expose the same tools.
- A missing id and an inaccessible id return `not_found`.
- `add_chart_widget` and the dashboard REST writes refuse a source from another workspace with `not_found`.

## Consequences

- Later refresh phases can read hashes and edges without a new store.
- Current live charts keep the live query path.
- Refresh execution stays off.
- Agent credential roles stay a later phase.
