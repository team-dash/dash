# ADR 0029: Dataset builder and join key help

## Status

Accepted

## Context

A user can merge sources through MCP. The model writes the spec. The Datasets page had no way to pick sources, choose join or union, and save a preview. Join keys also kept case and spaces, and Dash did not rank likely keys.

## Decision

- The Datasets page has a builder. The user picks two or more connected sources. Each step is a join or a union. The user picks the keys.
- Preview calls the merge engine. The page shows the rows, the quality panel, and the fan-out guard. Save uses the dataset import. The user must agree when the guard blocks the save.
- `keyNormalize` can set `trim` and `lower` on a two-source spec or on a join step. Dash applies trim, then lower. Omit the field to keep the key text. The memory engine and the DuckDB engine use the same key text.
- `suggest_join_keys` ranks keys for two resources. The score uses the column names, the type families, and a read-only sample. The tool does not add a source or a connector. The result is JSON. An error has `ok` false, a stable `code`, and `message`.
- The browser bundle does not import an adapter package, DuckDB, or a `node:` module. The page calls HTTP routes. Those routes call `@dash/merge`.
- The agent reference is [Merge tools for agents](../agents/merge-tools.md).

## Consequences

- A user can build a dataset without an MCP client.
- An agent can ask for ranked keys and can set key text in the spec.
- A saved spec can omit `keyNormalize`. Old specs stay valid.
