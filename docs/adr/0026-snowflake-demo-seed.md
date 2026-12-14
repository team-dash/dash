# ADR 0026: Snowflake demo seed

## Status

Accepted

## Context

[ADR 0010](0010-dev-seed-data-sources.md) stores the Fernway sample in the data sources an admin configured. [ADR 0025](0025-mysql-demo-seed.md) adds MySQL. A Snowflake source needs the same rows. The saved warehouse is small and it suspends when it is idle. Extra warehouses and per-row statements spend credits.

## Decision

- `@dash/seed` has a Snowflake writer. It uses `toConnectionOptions` and `createSnowflakeHttpClient` from `@dash/adapter-snowflake`. The saved source supplies the account, the user, the password, the warehouse, the database, the schema, and the role.
- Each domain is a schema named `fernway_<domain>` in that database. The adapter lists `table_schema` and `table_name`. A query uses `schema.table`. A prefixed table in the saved schema does not match that name.
- Tables keep the Fernway names. The names are unquoted, so Snowflake stores them in uppercase. `IDENTIFIER` resolves the lowercase resource name.
- The table `dash_seed_manifest` is in that schema. A second run drops only the tables that the manifest lists.
- The writer does not create tables in `INFORMATION_SCHEMA` or in the saved schema. It refuses the `SNOWFLAKE` and `SNOWFLAKE_SAMPLE_DATA` databases.
- An empty `fernway_<domain>` schema is absent. A schema with tables and no manifest is foreign.
- A string is `VARCHAR`. An integer is `NUMBER(10, 0)`. A decimal is `NUMBER(18, scale)`. A boolean is `BOOLEAN`. A date is `DATE`. A timestamp is `TIMESTAMP_NTZ`. JSON is `VARIANT`.
- The SQL API cannot `PUT` a file. The writer inserts with multi-row `INSERT`. One batch holds at most 1,000 rows, 16,000 expressions, and 700,000 characters.
- The writer does not create a warehouse. It does not change the warehouse size. The session stops a statement after 120 seconds. A lock wait stops after 30 seconds. Each HTTP call stops after 120 seconds.
- A selected Snowflake column gets a quoted alias. The result keeps the spelling from the query.
- The manifest is written before the load. A failed load can run again.
- Settings shows Target data source. **All sources** keeps the preference plan. One source receives every domain. A source whose kind wins no domain receives its best-fit domain.
- Remove sample data accepts the same source id. It drops only the seed data that source owns. **All sources** drops every seeded source.

## Consequences

- Postgres, MongoDB, BigQuery, Neo4j, Oracle, and MySQL keep their writers.
- All sources sends finance to every Snowflake source. The selected Snowflake source receives every domain.
- Finance prefers Snowflake when a Snowflake source exists. BigQuery is the next finance kind with a writer.
- Dash queries `fernway_<domain>.<table>`.
