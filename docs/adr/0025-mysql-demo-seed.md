# ADR 0025: MySQL demo seed

## Status

Accepted

## Context

[ADR 0010](0010-dev-seed-data-sources.md) stores the Fernway sample in the data sources an admin configured. [ADR 0024](0024-oracle-demo-seed.md) adds Oracle. A MySQL source, including a HeatWave source, needs the same rows. The saved Database field is often `mysql`. That schema is a system schema.

## Decision

- `@dash/seed` has a MySQL writer. It uses `mysqlPoolConfig` from `@dash/adapter-mysql`, so SSL, the CA PEM, and the self-signed option stay the same.
- Each domain is a database named `fernway_<domain>`. The writer runs `CREATE DATABASE IF NOT EXISTS`.
- Tables use the Fernway table names. They are not prefixed.
- The table `dash_seed_manifest` is in that domain database. A second run drops only the tables that the manifest lists.
- The writer does not create tables in `mysql`, `sys`, `information_schema`, or `performance_schema`.
- An empty `fernway_<domain>` database is absent. A database with tables and no manifest is foreign.
- A string key is `VARCHAR`. A long string that is not a key is `TEXT`. An integer is `INT`. A decimal is `DECIMAL(18, scale)`. A boolean is `TINYINT(1)`. A date is `DATE`. A timestamp is `DATETIME(3)`. JSON is `JSON`.
- The writer inserts with multi-row `INSERT`. One batch holds at most 400 rows.
- The writer commits the manifest before the load. MySQL commits each DDL statement. A failed load can run again.
- Settings shows Target data source. **All sources** keeps the preference plan. One source receives every domain. A source whose kind wins no domain receives its best-fit domain.
- Remove sample data accepts the same source id. It drops only the seed data that source owns. **All sources** drops every seeded source.

## Consequences

- Postgres, MongoDB, BigQuery, Neo4j, and Oracle keep their writers.
- A MySQL-only organization can receive every domain.
- Sales CRM prefers MySQL when a MySQL source exists.
- Dash queries `fernway_<domain>.<table>`. The schema list shows the connection database only. The qualified name still reads the domain database.
