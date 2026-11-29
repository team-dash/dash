# ADR 0001: PNPM monorepo layout

## Status

Accepted

## Context

Dash needs a single TypeScript codebase for the product UI, REST API, and MCP server, plus reusable types that every warehouse adapter can implement independently.

## Decision

- Node.js 24 (Active LTS) and PNPM workspaces. Members are declared in the root `pnpm-workspace.yaml` (`packages/*`).
- `packages/web` is the website (`@dash/web`) — TanStack Start hosts UX, REST routes, and MCP together.
- `packages/core` (`@dash/core`) holds adapter and domain types only.
- `packages/postgres-adapter` (`@dash/adapter-postgres`) is the Postgres warehouse adapter. `packages/mysql-adapter` (`@dash/adapter-mysql`) is the MySQL adapter. `packages/mariadb-adapter` (`@dash/adapter-mariadb`) is the MariaDB adapter. `packages/snowflake-adapter` (`@dash/adapter-snowflake`) is the Snowflake warehouse adapter. `packages/mongodb-adapter` (`@dash/adapter-mongodb`) is the MongoDB adapter. `packages/bigquery-adapter` (`@dash/adapter-bigquery`) is the BigQuery adapter. `packages/databricks-adapter` (`@dash/adapter-databricks`) is the Databricks SQL adapter. `packages/redshift-adapter` (`@dash/adapter-redshift`) is the Amazon Redshift adapter. `packages/stripe-adapter` (`@dash/adapter-stripe`) is the Stripe adapter. `packages/db2-adapter` (`@dash/adapter-db2`) is the IBM Db2 adapter. `packages/opensearch-adapter` (`@dash/adapter-opensearch`) is the Amazon OpenSearch adapter. `packages/documentdb-adapter` (`@dash/adapter-documentdb`) is the Amazon DocumentDB adapter. Additional adapters are their own packages under `packages/`.
- `packages/hana-adapter` (`@dash/adapter-hana`) is the SAP HANA adapter.
- `packages/cockroachdb-adapter` (`@dash/adapter-cockroachdb`) is the CockroachDB adapter.
- `packages/couchbase-adapter` (`@dash/adapter-couchbase`) is the Couchbase adapter.
- `packages/neo4j-adapter` (`@dash/adapter-neo4j`) is the Neo4j adapter.
- `packages/cassandra-adapter` (`@dash/adapter-cassandra`) is the Apache Cassandra adapter.
- `packages/oracle-adapter` (`@dash/adapter-oracle`) is the Oracle Database adapter.
- `packages/clickhouse-adapter` (`@dash/adapter-clickhouse`) is the ClickHouse adapter.
- `packages/dynamodb-adapter` (`@dash/adapter-dynamodb`) is the DynamoDB adapter.
- `packages/elasticsearch-adapter` (`@dash/adapter-elasticsearch`) is the Elasticsearch adapter.
- `packages/merge` (`@dash/merge`) checks a merge spec, asks a model for that spec, and joins two adapters. See [ADR 0020](0020-merge-spec-and-engine.md).

## Consequences

Adapters can be added without rewriting the app. The website depends on `@dash/core` and the adapters it currently hosts. New adapters register in `packages/web/src/server/adapters/registry.ts`.
