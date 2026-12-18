# @dash/merge

This package merges two Dash data sources.

- `validateMergeSpec` checks a `MergeSpec`.
- `MERGE_SPEC_JSON_SCHEMA` is the JSON Schema for that spec.
- `mergeToolError` turns a thrown error into `code`, `message`, and `issues`.
- `executeMerge` returns rows, a schema, quality facts, and a truncated flag.
- Quality has match percent, unmatched rows, duplicate keys, null keys, empty keys, and the fan-out ratio.
- `guard.maxRatio` sets the fan-out limit. The default is 1.5. A many-to-many key also blocks a save until the caller agrees.
- `truncated` is true when the output row count reaches the output cap. The default cap is 100000.
- `streamMerge` returns the same schema and a row stream.

The MCP tools that call this package are in a separate change. The contract is [ADR 0020](../../docs/adr/0020-merge-spec-and-engine.md).

## Tests

```bash
pnpm test:services:start
pnpm --filter @dash/merge test
```

Unit tests use in-memory adapters. They do not call a model.

`src/cross-dialect.integration.test.ts` joins real adapters. The pairs are Postgres with MongoDB, MySQL with Postgres, and MongoDB with ClickHouse. The file creates the database `merge_cross` on each cluster and drops it at the end. It does not change the fixture tables in `dash`.

The tests check inner, left, and full joins. They also check null keys, duplicate keys, decimals, dates, and key text. Case and spaces stay in the key.

Three strict joins do not match equal values. ClickHouse `Int32`, `Nullable(String)`, and `DateTime64` stay outside the type families. The key then keeps the runtime name. The tests record that result.

Strict mode rejects a Postgres or MySQL decimal key. The driver returns text, and the schema type is number. `keyCoercion` `number` or `string` joins those values. Equal decimal text matches with `string`. A number matches with `number`.
