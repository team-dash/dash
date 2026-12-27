# Refresh read tools

The full agent guide is [refresh-tools.md](refresh-tools.md).
Dash exposes four read tools over MCP and REST.
MCP and REST call one service layer.
Each call uses the caller workspace.
A missing id and an inaccessible id return the same `not_found` result.

The OpenAPI 3.1 document is [refresh-v1.yaml](../openapi/refresh-v1.yaml).

A success result is JSON with `ok` true.
An error result is JSON with `ok` false, a stable `code`, and `message`.

These tools do not start a refresh.
These tools do not add a scheduler.
Policy tools are in [refresh policy tools](refresh-policy-tools.md).
Job tools are in [refresh job tools](refresh-job-tools.md).

## inspect_schema

Read the schema of one data source in this workspace.

| Param | Meaning |
| --- | --- |
| `dataSourceId` | Id of a data source in this workspace. |

REST: `GET /api/refresh/inspect-schema?dataSourceId=`

## get_schema_hash

Return the SHA-256 schema hash for one source or one dataset.
Give `dataSourceId` or `datasetId`.
Do not give both.

Dash sorts tables and columns.
Dash normalizes type text and nullability.
Dash omits volatile fields.
Dash stores each new hash in `schema_snapshots` for this workspace.

| Param | Meaning |
| --- | --- |
| `dataSourceId` | Id of a data source in this workspace. |
| `datasetId` | Id of a dataset the caller can see. |

REST: `GET /api/refresh/schema-hash`

## get_dependency_map

List dependency edges in this workspace.
Optional filters are `fromKind`, `fromId`, `toKind`, and `toId`.

REST: `GET /api/refresh/dependencies`

## validate_dependencies

Check that each edge in this workspace still resolves.

REST: `POST /api/refresh/validate-dependencies`

## Errors

| Code | Meaning |
| --- | --- |
| `not_found` | Use an id that this workspace can read. |
| `invalid_request` | Fix the parameters and try again. |
| `schema_failed` | Dash could not read the source schema. |
