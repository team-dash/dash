# ADR 0020: Merge spec and merge engine

## Status

Accepted

## Context

A user asks a model to merge two data sources into one dataset. The sources can be any adapters. The calling model chooses the join. Dash does not call a model. A later change saves the dataset and can export it. This ADR defines the merge engine. It does not define the MCP tools, the Datasets tab, or the export.

## Decision

- The package is `@dash/merge` in `packages/merge`.
- A `MergeSpec` names two sources, a join, the join keys, the output columns, the filters, a dedupe rule, a key coercion, and the output schema.
- `validateMergeSpec` checks the spec. Pass the two `AdapterSchema` values when you have them. The function returns a spec with defaults and the output schema.
- `executeMerge` reads both adapters and returns rows plus the output schema.
- `streamMerge` returns the same schema and an async row stream.
- The caller passes the adapter for source A and the adapter for source B. The engine does not open connections and does not read stored secrets.

### MergeSpec

- `sourceA` and `sourceB` each have `dataSourceId` and `resource`. `resource` is an `AdapterQuery` resource name.
- `joinType` is `inner`, `left`, or `full`. A left join keeps every row from source A. A full join keeps every row from both sources.
- `keys` has 1 to 8 pairs. Each pair has `left` and `right` column names.
- `columns` has 1 to 64 entries. Each entry has `output`, `source` (`a` or `b`), `column`, and an optional `coerce` (`string`, `number`, `boolean`, or `date`).
- `filters` has 0 to 32 filters. Each filter has `source`, `column`, `op`, and `value`. `op` is a `FilterOperator` from `@dash/core`.
- `dedupe` is `all`, `first`, or `last`. The default is `all`. `first` keeps the first right row for a key. `last` keeps the last right row. The right source order is the adapter order after `orderBy` on the join keys.
- `keyCoercion` is `strict`, `string`, or `number`. The default is `strict`.
- `guard` is optional. `guard.maxRatio` is the largest fan-out ratio. The default is 1.5.
- `outputSchema` lists `name`, `type`, and `nullable` in column order. Omit it on input. The engine fills it. A value you set must match that result.

### Validation

- Column names and output names use the identifier rule from `assertIdentifier`.
- `resource` uses the rule from `splitResourceName`.
- The resource must match one schema resource. A short name is valid only when it is unique. Two matches are ambiguous.
- Each column and filter must name a column on that resource. Two schema columns with the same name are ambiguous.
- Output names must be unique. Names that differ only by case are ambiguous.
- With `strict`, the two sides of a key must share a type family. The families are `number`, `string`, `boolean`, and `date`. Set `keyCoercion` when the families differ.
- A left join marks each source B column nullable. A full join marks every output column nullable.
- The output type is the coerce target, or the type family. An unknown adapter type stays as the adapter wrote it.
- `validateMergeSpec` throws `MergeSpecError`. `code` is `invalid` or `ambiguous`. `issues` lists `path` and `message`.
- `MERGE_SPEC_JSON_SCHEMA` is the JSON Schema for the object the model writes. `mergeSpecSchema` is the same shape for a caller that already uses Zod.
- `mergeToolError` turns a thrown value into `{ code, message, issues }`. A spec error keeps its code. The message lists each path and says to fix the spec and try again. A driver error becomes a fixed sentence. The connection text stays out.

### Tools

The MCP tools are a separate change. That change owns `describe_sources`, `propose_merge`, `run_merge`, and `export_dataset`. Those tools import this package. This package does not register a tool.

### Execution

- The engine calls `introspectSchema` on each adapter, then checks the spec again.
- It reads with `query`. Filters and the needed columns go in that query. The read uses `limit` and `offset`.
- The default batch is 1000 rows. The maximum batch is 10000 rows.
- The default cap is 100000 source rows for each source and 100000 output rows. `MergeExecuteOptions` can set a different cap.
- The engine reads each source in pages. The query has the filters, the columns, and the key order.
- The in-memory engine hash-joins those rows. A large merge can use DuckDB instead. See [ADR 0028](0028-duckdb-merge-engine.md).
- A null key does not match a null key.
- `strict` compares values in the schema type family. A value from another family throws `MergeExecutionError`. An unknown family keeps the runtime type, so the text `1` does not match the number `1`.
- A number family also accepts numeric text. The engine compares a decimal string, so `10.50` matches `10.5`. A large value does not pass through a binary float.
- ClickHouse integer, float, decimal, and date names map to those families. `Nullable` and `LowCardinality` expose the inner type.
- `string` compares the text form. The number `1` matches the text `1`. The text `1.0` does not match the number `1`.
- `number` compares the numeric value. The text `1.0` matches the number `1`.
- A date key accepts a `Date` or date text. A coerced date is a UTC ISO string.
- `executeMerge` marks an output column nullable when a returned row holds null in it. Some adapters infer the schema from a sample, so a column can be null outside that sample. `streamMerge` returns the schema before the rows, so its schema does not change.
- `streamMerge` returns the schema, then the rows. The output cap throws before the first row. Discard rows when the stream throws.
- The engine does not write a dataset and does not export rows.

### Quality

`executeMerge` returns `quality` with the rows.

- Match percent is the share of rows on one side that have a match on the other side. The value is null when that side has no rows.
- Unmatched rows are the rows with no match. Each side also has a short sample of unmatched keys. A null key is not in that sample.
- Each side has the row count, the distinct key count, and the duplicate key count. A duplicate key is a key on more than one row.
- Null keys and empty keys have separate counts. A null key does not match a null key. An empty key is blank text.
- Fan-out is the output row count divided by the left row count. The result also has the largest match count for one key.
- `truncated` is true when the output row count reaches the output cap for that run. The default cap is 100000. A count of 1000 does not set the flag.

### Fan-out guard

The guard blocks a save when the fan-out ratio is above the limit. The default limit is 1.5. Set `guard.maxRatio` to use another limit.

The guard also blocks a save when one key has many rows on both sides. `dedupe` can lower the fan-out. The many-to-many check still uses the source rows.

`propose_merge` returns the quality. `run_merge` does not save the dataset until `acknowledgeGuard` is true. The output cap stays 100000 rows.

## Consequences

- A version 2 plan can stack rows or join three or more sources. See [ADR 0027](docs/adr/0027-merge-union-and-plans.md). A two-source spec stays valid.
- The Datasets tab can call `executeMerge` or `streamMerge` and store `schema` and `rows`.
- Export can read that schema and those rows.
- The MCP tools call `validateMergeSpec`, `executeMerge`, and `mergeToolError`. They pass `MERGE_SPEC_JSON_SCHEMA` to the model.
- A join of two very large sources holds the right source in memory. The caps stop a read that does not end.

Import the contract from `@dash/merge`:

```ts
import {
  MERGE_SPEC_JSON_SCHEMA,
  executeMerge,
  mergeToolError,
  streamMerge,
  validateMergeSpec,
} from "@dash/merge";
```
