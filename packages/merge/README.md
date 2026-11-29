# @dash/merge

This package merges two Dash data sources.

- `validateMergeSpec` checks a `MergeSpec`.
- `MERGE_SPEC_JSON_SCHEMA` is the JSON Schema for that spec.
- `mergeToolError` turns a thrown error into `code`, `message`, and `issues`.
- `executeMerge` returns rows and a schema.
- `streamMerge` returns the same schema and a row stream.

The MCP tools that call this package are in a separate change. The contract is [ADR 0020](../../docs/adr/0020-merge-spec-and-engine.md).

## Tests

```bash
pnpm --filter @dash/merge test
```

Tests use in-memory postgres and mongodb adapters. They do not call a model.
