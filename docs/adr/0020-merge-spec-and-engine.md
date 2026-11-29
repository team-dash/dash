# ADR 0020: Merge spec and merge engine

## Status

Accepted

## Context

A user asks a model to merge two data sources into one dataset. The sources can be any adapters. The calling model chooses the join. Dash does not call a model. A later change saves the dataset and can export it. This ADR defines the merge contract and the MCP tools. It does not define the Datasets tab or the export.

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

### Tools

Dash exposes the merge on the MCP server, next to `get_schema` and `query_data`.

- `inspect_merge_sources` takes `sourceA` and `sourceB`. Each value has `dataSourceId` and `resource`. An optional `sampleSize` is an integer from 1 to 20. The default is 5.
- The tool returns both schemas, sample rows for the named resources, and `mergeSpecSchema`.
- `merge_data` takes one merge spec. Its input schema is `MERGE_SPEC_JSON_SCHEMA`. The model writes that object.
- `merge_data` returns at most 1000 rows. A larger result tells the model to add a filter and try again.
- A bad spec does not throw past the tool. The tool text says the spec is `invalid` or `ambiguous`, lists each `path` and message, and says to fix the spec and try again.
- A missing data source tells the model to call `list_data_sources`. A driver error does not include the connection text.
- A missing resource names the resources on that source, up to 20 names.

### Execution

- The engine calls `introspectSchema` on each adapter, then checks the spec again.
- It reads with `query`. Filters and the needed columns go in that query. The read uses `limit` and `offset`.
- The default batch is 1000 rows. The maximum batch is 10000 rows.
- The default cap is 100000 source rows for each source and 100000 output rows. `MergeExecuteOptions` can set a different cap.
- The engine loads the right source in batches, then indexes it. The engine streams the left source in batches. Adapters do not share one sort order, so the engine uses a hash join.
- A null key does not match a null key.
- `strict` compares values in the schema type family. A value from another family throws `MergeExecutionError`. An unknown family keeps the runtime type, so the text `1` does not match the number `1`.
- `string` compares the text form. The number `1` matches the text `1`. The text `1.0` does not match the number `1`.
- `number` compares the numeric value. The text `1.0` matches the number `1`.
- A date key accepts a `Date` or date text. A coerced date is a UTC ISO string.
- The stream can throw after it yields some rows. Discard those rows when the stream throws.
- The engine does not write a dataset and does not export rows.

## Consequences

- The Datasets tab can call `executeMerge` or `streamMerge` and store `schema` and `rows`.
- Export can read that schema and those rows.
- A model calls `inspect_merge_sources`, writes a spec, and calls `merge_data`.
- A join of two very large sources holds the right source in memory. The caps stop a read that does not end.

Import the contract from `@dash/merge`:

```ts
import {
  MERGE_SPEC_JSON_SCHEMA,
  executeMerge,
  previewMergeSources,
  runMergeSpec,
  streamMerge,
  validateMergeSpec,
} from "@dash/merge";
```
