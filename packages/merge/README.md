# @dash/merge

This package merges two Dash data sources.

- `validateMergeSpec` checks a `MergeSpec`.
- `previewMergeSources` reads both schemas and sample rows.
- `runMergeSpec` runs a spec that a model wrote.
- `executeMerge` returns rows and a schema.
- `streamMerge` returns the same schema and a row stream.

The MCP tools are `inspect_merge_sources` and `merge_data`. The contract is [ADR 0020](../../docs/adr/0020-merge-spec-and-engine.md).

## Tests

```bash
pnpm --filter @dash/merge test
```

Tests use in-memory postgres and mongodb adapters. They do not call a model.
