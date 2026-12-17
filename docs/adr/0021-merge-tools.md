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
- `propose_merge` takes the model spec. It calls `validateMergeSpec`, then `executeMerge` for a short preview. It stores a proposal and returns plain-language lines, the preview, and the quality.
- The quality has match percent, unmatched rows, duplicate keys, null keys, empty keys, and the fan-out ratio. The Datasets page shows the same facts after a save.
- `run_merge` imports that proposal into the Datasets tab. `confirmed` must be true. Dash runs the stored spec, not a new spec. `propose_merge` can send `prompt`. The import stores that text when the caller sends it.
- `run_merge` does not save the dataset when the fan-out guard blocks it. Set `acknowledgeGuard` to true only after the user agrees. The reply has the quality.
- `truncated` is true when the row count reaches the output cap. The default cap is 100000.
- When a dataset already has that name, `run_merge` does not replace it. `overwrite` must be true, and only after the user agrees.
- `export_dataset` sends a dataset to the preferred provider. `providerId` overrides that provider.
- A tool error is JSON with `code`, `message`, and `issues` when the spec is invalid or ambiguous.
- `validateMergeSpec`, `executeMerge`, `MERGE_SPEC_JSON_SCHEMA`, and `mergeToolError` come from `@dash/merge`.
- `run_merge` calls the dataset import service. The rows, the schema, and the provenance go to the workspace.
- The import stores the prompt and the spec when the caller sends them.
- `export_dataset` calls the dataset export service. The destination is the preferred provider of the workspace. `providerId` selects another provider.
- Each workspace has one preferred provider. Each member of the workspace uses it. The Settings page shows it. The owner of a personal workspace or an organization admin changes it with `PUT /api/workspaces/:id/export-preference`.
- The export mode is create. This tool does not replace rows.
- An unsupported provider returns `export_unsupported`.

## Consequences

A model can merge two sources through MCP. The user sees the preview before Dash saves the dataset. Dash does not call a network model and does not store an API key.

`propose_merge` runs `executeMerge` and shows the first 8 rows. The engine still applies its row cap.

A restart keeps each saved dataset. A proposal stays in process memory until `run_merge` reads it. A restart clears open proposals.
