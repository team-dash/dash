# ADR 0027: Union and multi-source merge plans

## Status

Accepted

## Context

A merge can need more than two sources. A user may also want to stack rows instead of joining them. The two-source spec from [ADR 0020](0020-merge-spec-and-engine.md) is already stored on datasets. Those datasets must stay readable.

## Decision

- A spec with `sourceA` and `sourceB` stays a two-source join. `validateMergeSpec` and `executeMerge` keep that shape. The spec does not gain a `version` field.
- Set `version` to 2 to use a plan. A plan has `sources` and `steps`.
- Each source has an `alias`, a `dataSourceId`, and a `resource`. A plan has 2 to 8 sources.
- Steps run in order. A step has 1 to 8 entries. A later step refers to an earlier step by its `as` name.
- A join step has `left`, `right`, `joinType`, `keys`, and `columns`. `from` names the input. Filters, dedupe, key coercion, and `guard` match the two-source spec.
- A union step stacks rows from two or more inputs. Omit `mapping` to align columns by name. Set `mapping` to choose the output columns.
- When column families differ, the union casts every value to text with the existing cast rules. A shared family stays as that family. An explicit `coerce` uses that cast.
- The provenance column stores the input alias. The default name is `_source`. Set `provenance` to false to omit it. A matching output name is an error.
- `dedupe` `all` keeps every row. `first` keeps the first copy. `last` keeps the last copy. The key is the data columns, not the provenance column.
- Output names in one step must be unique. Names that differ only by case are ambiguous.
- Each join step returns the quality facts from ADR 0020. The fan-out guard uses that step. `quality.steps` lists every step. `quality.guard.blocked` is true when any join step is blocked.
- `propose_merge` and `run_merge` accept a two-source spec or a version 2 plan. The preview and the Datasets page show `quality.steps` when the plan has steps.
- The engine reads only the adapters the caller already opened. This change adds no connector.

## Consequences

- A stored two-source spec still loads. A new dataset can store a version 2 plan.
- `MERGE_SPEC_JSON_SCHEMA` lists both shapes. The model can write either one.
- A chain holds each step result in memory. The row caps from ADR 0020 still apply. A large step can run in DuckDB. See [ADR 0028](0028-duckdb-merge-engine.md).
