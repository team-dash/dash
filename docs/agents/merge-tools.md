# Merge tools for agents

Dash exposes merge tools over MCP. Any MCP client can call them. The model writes the spec. Dash does not call a model. Read the tool description and the input schema on the tool list. This page is the same contract in one place.

## Tools

### describe_sources

List data sources, or describe the ones you name.

| Param | Meaning |
| --- | --- |
| `dataSourceIds` | Omit it to list ids and names. Pass it to get each schema. |
| `resources` | Optional samples. Each item has `dataSourceId` and `resource`. |

The result has `sources`, `hint`, and `mergeSpecSchema`. Write the spec to match `mergeSpecSchema`. Do not invent a column or a resource.

### suggest_join_keys

Rank likely join keys for two resources.

| Param | Meaning |
| --- | --- |
| `left` | `dataSourceId` and `resource` for one side. |
| `right` | `dataSourceId` and `resource` for the other side. |

The result has `suggestions` and `sampleRows`. Each suggestion has `left`, `right`, `score`, `rank`, and `keyCoercion`. `score` is from 0 to 1. Rank 1 is the best key.

The score uses the column names, the type families, and the sampled values. Dash reads the sample. It does not write to the source.

Use `keyCoercion` from the suggestion on the join. Same type families use `strict`. Text and a number use `number`, so `1.0` matches `1`.

Example:

```json
{
  "left": { "dataSourceId": "pg", "resource": "customers" },
  "right": { "dataSourceId": "bq", "resource": "orders" }
}
```

### propose_merge

Check a spec and return a preview.

| Param | Meaning |
| --- | --- |
| `spec` | A two-source join or a version 2 plan. |
| `name` | Optional dataset name. Dash uses the resource names when you omit it. |
| `prompt` | Optional user text. Dash stores it with the dataset. |

The result JSON has `proposalId`, `summary`, `preview`, `quality`, `spec`, `engine`, `engineFallback`, and `next`.

- `preview.truncated` is true when the row count reaches the output cap. The default cap is 100000. `preview.outputLimit` is that cap.
- `quality` has match percent, unmatched rows, duplicate keys, null keys, empty keys, and `fanOut`.
- `quality.guard.blocked` is true when the fan-out ratio is above the limit. A key with many rows on both sides also blocks the save. The default limit is 1.5. Set `guard.maxRatio` to change it.
- `quality.steps` lists each step of a version 2 plan. A join step has `join`. A union step has `union`.
- `engine` is `memory` or `duckdb`. `engineFallback` is true when DuckDB did not load and Dash used the in-memory engine.
- `spec.keyCoercion` is the coercion Dash kept. `strict` compares one type family. `string` compares text. `number` compares the numeric value.
- `spec.keyNormalize` is optional. `trim` removes space at the start and the end of each key. `lower` compares the key in lower case. Dash applies trim, then lower. Omit the field to keep the key text. A join step can set the same object.

Show the summary, the preview, and the quality to the user. Do not call `run_merge` until the user confirms the preview.

### run_merge

Save a confirmed preview.

| Param | Meaning |
| --- | --- |
| `proposalId` | The id from `propose_merge`. |
| `confirmed` | True only after the user confirms the preview. |
| `overwrite` | True only after the user agrees to replace a dataset with the same name. |
| `acknowledgeGuard` | True only after the user agrees to a fan-out warning. |

The result JSON has `datasetId`, `datasetUrl`, `rowCount`, `truncated`, `outputLimit`, `quality`, `engine`, and `engineFallback`. Give the link to the user. The save records a refresh recipe. Refresh tools are in [Refresh tools for agents](refresh-tools.md).

### export_dataset

Export a saved dataset.

| Param | Meaning |
| --- | --- |
| `datasetId` | The id from `run_merge`. |
| `providerId` | Omit it to use the preferred provider. |
| `providerLabel` | Display name for `providerId`. |

## Engine

Set `engine` on the spec.

- `auto` uses DuckDB when the input has more than 10000 rows. A smaller merge stays in memory. Omit `engine` to use `auto`.
- `memory` forces the in-memory engine.
- `duckdb` forces DuckDB.

DuckDB runs in the process. It joins rows that the existing adapters already returned. It does not read a new source. The output cap stays 100000 rows.

## Key types

`keyCoercion` is `strict`, `string`, or `number`. The default is `strict`.

- `strict` compares one type family. The text `10.50` matches the number `10.5`.
- `string` compares text. The number `1` matches the text `1`. The text `1.0` does not match the number `1`.
- `number` compares the numeric value. The text `1.0` matches the number `1`.

Set `string` or `number` when the families differ.

## Key text

`keyNormalize` is optional. Set it on a two-source spec or on a join step.

- `trim` removes space at the start and the end of each key.
- `lower` compares the key in lower case.
- Dash applies trim, then lower.
- Omit the field to keep the key text.

The memory engine and the DuckDB engine use the same key text.

## Errors

An error is JSON. `ok` is false. `code` is stable. `message` tells you what to do next. `issues` lists `path` and `message` when the spec is wrong.

| Code | Meaning |
| --- | --- |
| `invalid_spec` | Fix the spec and try again. |
| `invalid_request` | Name a data source and a resource on each side. |
| `resource_not_found` | Use a resource from `describe_sources`. |
| `ambiguous_spec` | Use a qualified resource or column name. |
| `malformed_spec` | The spec text is not valid JSON. |
| `source_not_found` | Call `describe_sources` and use one of those ids. |
| `confirmation_required` | Show the preview. Call `run_merge` with `confirmed` true after the user agrees. |
| `proposal_not_found` | Call `propose_merge` again. |
| `overwrite_required` | Ask the user. Then set `overwrite` true. |
| `fan_out_guard` | Show `quality`. Set `acknowledgeGuard` true only after the user agrees. |
| `merge_failed` | Read `message`. Check the data source ids and the resource names. |
| `dataset_not_found` | Use a `datasetId` from `run_merge`. |
| `provider_required` | Ask the user which provider to use. Then pass `providerId`. |
| `import_failed` | The save failed. No dataset was stored. |
| `export_failed` | The export failed. Read `message`. |

## Examples

Two-source join:

```json
{
  "sourceA": { "dataSourceId": "pg", "resource": "customers" },
  "sourceB": { "dataSourceId": "bq", "resource": "orders" },
  "joinType": "inner",
  "keys": [{ "left": "id", "right": "id" }],
  "columns": [{ "output": "id", "source": "a", "column": "id" }],
  "keyCoercion": "strict",
  "keyNormalize": { "trim": true, "lower": true }
}
```

Union of three sources:

```json
{
  "version": 2,
  "sources": [
    { "alias": "a", "dataSourceId": "pg", "resource": "customers" },
    { "alias": "b", "dataSourceId": "bq", "resource": "orders" },
    { "alias": "c", "dataSourceId": "my", "resource": "tickets" }
  ],
  "steps": [{ "op": "union", "inputs": ["a", "b", "c"] }]
}
```

Forced DuckDB engine:

```json
{
  "sourceA": { "dataSourceId": "pg", "resource": "customers" },
  "sourceB": { "dataSourceId": "bq", "resource": "orders" },
  "joinType": "left",
  "keys": [{ "left": "id", "right": "id" }],
  "columns": [{ "output": "id", "source": "a", "column": "id" }],
  "engine": "duckdb",
  "guard": { "maxRatio": 2 }
}
```
