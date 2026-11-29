# ADR 0021: Merge tools for a connected model

## Status

Accepted

## Context

A user asks a connected model to merge two Dash data sources. Dash is a plugin. The model decides the join. Dash must not call a model, and it must not add a prompt box for that decision.

The merge contract lives in `@dash/merge` (pull request 140, ADR 0020). That package validates a spec and runs it. `generateMergeSpec` is not part of this flow. The model writes the `MergeSpec`.

## Decision

- Dash adds four MCP tools next to the existing data-source tools.
- `describe_sources` lists sources. With ids, it returns schemas. With resource names, it returns a sample of rows. Every result includes `mergeSpecSchema`, the JSON Schema for a `MergeSpec`.
- A spec error uses `formatMergeError`. The text names the code, says to try again, and lists each path.
- `propose_merge` takes the model spec. It calls `validateMergeSpec`, then `executeMerge` for a short preview. It stores a proposal and returns plain-language lines plus the preview.
- `run_merge` imports that proposal into the Datasets tab. `confirmed` must be true. Dash runs the stored spec, not a new spec.
- When a dataset already has that name, `run_merge` does not replace it. `overwrite` must be true, and only after the user agrees.
- `export_dataset` sends a dataset to the preferred provider. `providerId` overrides that provider.
- A tool error is JSON with `code`, `message`, and `issues` when the spec is invalid or ambiguous.
- `packages/web/src/merge/services.ts` holds the stand-in `validateMergeSpec` and `executeMerge`. Replace them with the `@dash/merge` exports when pull request 140 lands.
- Pull request 2 replaces the dataset store. Pull request 3 replaces the export and the preferred provider.

## Consequences

A model can merge two sources through MCP. The user sees the preview before Dash saves the dataset. Dash does not call a network model and does not store an API key.

The stand-in stops at the row cap. The package throws past the cap. The preview asks for at most 8 rows.

The dataset list is in process memory until pull request 2 stores it. A restart clears the list.
