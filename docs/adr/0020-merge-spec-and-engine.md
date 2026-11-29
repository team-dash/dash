# ADR 0020: Merge spec and merge engine

## Status

Accepted

## Context

A user asks Dash to merge two data sources into one dataset. The sources can be any adapters. The model chooses the join. A later change saves the dataset and can export it. This ADR defines the merge contract only. It does not define the Datasets tab, the export, or the prompt screen.

## Decision

- The package is `@dash/merge` in `packages/merge`.
- A `MergeSpec` names two sources, a join, the join keys, the output columns, the filters, a dedupe rule, a key coercion, and the output schema.
- `validateMergeSpec` checks the spec. Pass the two `AdapterSchema` values when you have them. The function returns a spec with defaults and the output schema.
- `generateMergeSpec` sends the prompt and both schemas to an `LlmClient`. It parses one JSON object. It returns a valid `MergeSpec`. It throws `MergeSpecError` when the reply is invalid, malformed, or ambiguous.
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

### Model reply

- `LlmClient.complete` receives `system`, `user`, and `jsonSchema`. The client returns `{ text }`.
- Tests pass a fake client. This package does not call a network model.
- The reply must be one JSON object. A list, extra text, or the fields `alternatives`, `options`, or `candidates` are ambiguous.
- Text that is not JSON is malformed. `code` is `malformed`.
- A JSON object that fails the spec is invalid.
- The engine sets `sourceA`, `sourceB`, and `outputSchema`. The model does not set them.
- The prompt can have at most 8000 characters.
- `MERGE_DRAFT_JSON_SCHEMA` is the JSON Schema for the model object.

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
- The prompt screen can call `generateMergeSpec` with an `LlmClient`, then pass the spec to the engine.
- A join of two very large sources holds the right source in memory. The caps stop a read that does not end.

Import the contract from `@dash/merge`:

```ts
import {
  executeMerge,
  generateMergeSpec,
  streamMerge,
  validateMergeSpec,
} from "@dash/merge";
```
