# @dash/seed

Demo seed data for Dash. This package generates Fernway, Inc., a fictional B2B SaaS company, and writes it into configured data sources. The web app uses it from **Settings → Sample company data** when `DEMO_ENVIRONMENT=true`.

## Parts

- `generateDataset({ asOf, size, seed })` returns seven domains: product database, billing, sales CRM, finance warehouse, product analytics, marketing analytics, and customer support. The output is a pure function of its options.
- `planSeed(sources, size)` gives each domain a target source by kind preference.
- `buildDashboards(asOf, resolve)` turns the dashboard specs into Dash widgets for the targets.
- `createSeedWriter(config)` returns a writer for Postgres, MongoDB, BigQuery, or Neo4j. Each writer refuses a target that it did not create. The Neo4j writer also stores a commerce graph. The other engines do not store that graph. The questions are in [Neo4j seed questions](../../docs/neo4j-seed-questions.md).

## Tests

The generator, plan, and dashboard tests need no services. The writer tests use the Compose clusters:

```bash
pnpm test:services:start
pnpm --filter @dash/seed test
```

See the root README and [ADR 0010](../../docs/adr/0010-dev-seed-data-sources.md).
