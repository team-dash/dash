# @dash/seed

Demo seed data for Dash. This package generates Fernway, Inc., a fictional B2B SaaS company, and writes it into configured data sources. The web app uses it from **Settings → Sample company data** when `DEMO_ENVIRONMENT=true`.

## Parts

- `generateDataset({ asOf, size, seed })` returns seven domains: product database, billing, sales CRM, finance warehouse, product analytics, marketing analytics, and customer support. The output is a pure function of its options.
- `planSeed(sources, size)` gives each domain to every usable source of the preferred kind. A source whose kind wins no domain receives one domain. That domain is the best fit for the kind.
- `buildDashboards(asOf, resolve)` turns the dashboard specs into Dash widgets for the targets.
- `createSeedWriter(config)` returns a writer for Postgres, MongoDB, BigQuery, Neo4j, Oracle, or MySQL. Each writer refuses a target that it did not create. The Neo4j writer also stores a commerce graph. The other engines do not store that graph. The questions are in [Neo4j seed questions](../../docs/neo4j-seed-questions.md). Oracle stores each table as `fernway_<domain>_<table>` in the connected schema. MySQL stores each domain in a database named `fernway_<domain>`. The table `dash_seed_manifest` is in that database.

## Neo4j demo command

`pnpm --filter @dash/seed seed:neo4j-demo` writes every Fernway domain and the commerce graph to one Neo4j database. The size is `small`. The as-of date is `2026-11-01`.

The command reads `NEO4J_DEMO_URI`, `NEO4J_DEMO_USER`, and `NEO4J_DEMO_PASSWORD`. It does not connect to Postgres or MongoDB. `pnpm --filter @dash/seed neo4j-demo:keepalive` runs one read query. See [ADR 0023](../../docs/adr/0023-neo4j-demo-seed.md).

## Oracle demo command

`pnpm --filter @dash/seed seed:oracle-demo` writes every Fernway domain to one Oracle schema. The size is `small`. The as-of date is `2026-11-01`.

The command reads `ORACLE_DEMO_HOST`, `ORACLE_DEMO_SERVICE_NAME`, `ORACLE_DEMO_USER`, `ORACLE_DEMO_PASSWORD`, `ORACLE_DEMO_WALLET_PEM`, and `ORACLE_DEMO_WALLET_PASSWORD`. Set the user to `ADMIN`. You can set `ORACLE_DEMO_PORT`. When you omit it, the port is `1522`. The command does not connect to Postgres or MongoDB. See [ADR 0024](../../docs/adr/0024-oracle-demo-seed.md).

## Tests

The generator, plan, and dashboard tests need no services. The writer tests use the Compose clusters:

```bash
pnpm test:services:start
pnpm --filter @dash/seed test
```

See the root README and [ADR 0010](../../docs/adr/0010-dev-seed-data-sources.md).
