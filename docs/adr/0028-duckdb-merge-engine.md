# ADR 0028: DuckDB merge engine

## Status

Accepted

## Context

The merge engine in [ADR 0020](0020-merge-spec-and-engine.md) holds the join in memory. A wide fan-out or a long chain can exceed that memory. Dash already pushes filters, columns, order, and pages to each adapter. The join still runs after those reads.

## Decision

- `@dash/merge` has two engines. The in-memory engine is the current hash join. The DuckDB engine is the other.
- DuckDB uses the official package `@duckdb/node-api` at version `2.0.1-r.1`. It runs in the process. It does not start a server. It does not call a cloud service.
- DuckDB does not read a new source. It does not load `httpfs`, S3, Parquet, Postgres, MySQL, or any other extension. The existing adapters still return the rows.
- Each engine reads the pushed-down rows. DuckDB loads those rows into temporary tables. The column type follows the type family from `columnTypeFamily`. A number column that holds decimal text stays text, so the value stays exact. A date column is a timestamp. A boolean column is a boolean. Other columns are text.
- DuckDB joins and stacks the rows in SQL. Dedup uses the same first, last, and all rules. Dash then projects each cell with the same cast helpers as the in-memory engine.
- Both engines return the same rows, the same quality facts, and the same fan-out guard.
- `engine` can be `auto`, `memory`, or `duckdb`. Set it on the spec or on `MergeExecuteOptions`. The option wins when both are set. `auto` uses DuckDB when the input row count is above 10000. Set `duckdbRowThreshold` to change that count.
- The output cap stays 100000 rows. `maxOutputRows` can set a lower cap. A result that reaches the cap sets `truncated`. A result past the cap throws.
- DuckDB uses a 256MB memory limit and a 1GB spill limit. Set `duckdbMemoryLimit` and `duckdbMaxTempDirectorySize` to change them. Use a size such as `256MB`. Spill files go to a temporary directory. Set `duckdbTempDirectory` to choose the directory.
- The result field `engine` names the engine that ran. `engineFallback` is true when DuckDB did not load and Dash used the in-memory engine.
- The browser bundle does not import DuckDB, an adapter package, or a `node:` module.
- The MCP tools publish `engine`, the quality facts, and the version 2 plan. An agent can read the tool schema. The reference is [Merge tools for agents](../agents/merge-tools.md).
- The demo image is `linux/amd64` Debian. The web build copies the native module into the server output. The container can load it. A host that cannot load the module uses the in-memory engine. The Cloudflare Worker does not run DuckDB. The container does.

## Consequences

- A small merge stays on the in-memory engine. A large merge can spill to disk.
- The two engines must stay in parity. The parity tests and the cross-dialect tests run both engines.
- A saved spec can name the engine. Omit `engine` to keep the old shape.
