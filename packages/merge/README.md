# @dash/merge

This package merges two Dash data sources.

- `validateMergeSpec` checks a `MergeSpec`.
- `generateMergeSpec` builds a spec from a prompt and two schemas.
- `executeMerge` runs the spec and returns rows and a schema.
- `streamMerge` returns the same schema and a row stream.

The contract is [ADR 0020](../../docs/adr/0020-merge-spec-and-engine.md).

## Tests

```bash
pnpm --filter @dash/merge test
```

Tests use a fake model client. They read in-memory postgres and mongodb adapters.
