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
pnpm --filter @dash/merge test
```

Tests use in-memory postgres and mongodb adapters. They do not call a model.
