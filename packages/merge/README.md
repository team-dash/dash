# @dash/merge

This package merges Dash data sources.

- `validateMergeSpec` checks a `MergeSpec`.
- A spec with `sourceA` and `sourceB` is a two-source join. That shape stays valid.
- Set `version` to 2 to name sources and run join or union steps in order.
- A union stacks rows. Columns align by name, or you set `mapping`. The provenance column is `_source` unless you rename it or set it to false.
- Each join step reports quality and uses the fan-out guard. `quality.steps` lists every step.
- `MERGE_SPEC_JSON_SCHEMA` is the JSON Schema for a two-source spec or a version 2 plan.
- `mergeToolError` turns a thrown error into `code`, `message`, and `issues`.
- `executeMerge` returns rows, a schema, quality facts, a truncated flag, and the engine name.
- `engine` is `auto`, `memory`, or `duckdb`. Set it on the spec or on `MergeExecuteOptions`. The option wins when both are set.
- `auto` uses the in-memory engine for a small merge. It uses DuckDB when the input has more than 10000 rows. Set `duckdbRowThreshold` to change that count.
- DuckDB is `@duckdb/node-api` 2.0.1-r.1. It runs in the process. It does not open a server. It does not read a new source. It joins rows that the existing adapters already returned.
- DuckDB uses a 256MB memory limit and a 1GB spill limit. The output cap stays 100000 rows.
- `engineFallback` is true when DuckDB did not load. Dash then uses the in-memory engine. The demo container copies the native module into the server output. A host that cannot load it still returns rows.
- Quality has match percent, unmatched rows, duplicate keys, null keys, empty keys, and the fan-out ratio.
- `guard.maxRatio` sets the fan-out limit. The default is 1.5. A many-to-many key also blocks a save until the caller agrees.
- `keyNormalize` can trim a join key and compare it in lower case. Dash applies trim, then lower. Omit it to keep the key text. The memory engine and the DuckDB engine use the same key text.
- `suggestJoinKeys` ranks likely join keys from column names, type families, and sampled values. It does not read a new source.
- `truncated` is true when the output row count reaches the output cap. The default cap is 100000.
- `streamMerge` returns the same schema and a row stream.

The MCP tools that call this package are in `@dash/web`. The agent reference is [Merge tools](../../docs/agents/merge-tools.md). The two-source contract is [ADR 0020](../../docs/adr/0020-merge-spec-and-engine.md). Unions and plans are [ADR 0027](../../docs/adr/0027-merge-union-and-plans.md). The engines are [ADR 0028](../../docs/adr/0028-duckdb-merge-engine.md).

## Tests

```bash
pnpm test:services:start
pnpm --filter @dash/merge test
```

Unit tests use in-memory adapters. They do not call a model.

`src/engine-parity.test.ts` runs one spec on both engines. The rows, the schema, and the quality must match. The cases are inner, left, and full joins, unions, a three-source chain, null keys, duplicate keys, decimals, dates, and key normalization.

`src/cross-dialect.integration.test.ts` joins real adapters. Each case runs on both engines. The pairs are Postgres with MongoDB, MySQL with Postgres, and MongoDB with ClickHouse. The file creates the database `merge_cross` on each cluster and drops it at the end. It does not change the fixture tables in `dash`.

The tests check inner, left, and full joins. They also check null keys, duplicate keys, decimals, dates, and key text. The default key keeps case and spaces. Set `keyNormalize` to trim the key or to compare it in lower case.

A strict number key accepts decimal text. The text `10.50` matches `10.5`. The comparison keeps a decimal string, so a large value stays exact. String coercion still keeps the original text.

ClickHouse `Int32`, `UInt64`, `Float64`, `Decimal`, `Date`, `DateTime`, and `DateTime64` map to a type family. `Nullable` and `LowCardinality` expose the inner type.
