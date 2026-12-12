# ADR 0023: Neo4j demo seed

## Status

Accepted

## Context

[ADR 0010](0010-dev-seed-data-sources.md) stores the Fernway sample company in Postgres, MongoDB, and BigQuery. The Neo4j adapter can read one label, one relationship type, or a read-only Cypher statement. A graph of the same rows lets a developer browse accounts, users, plans, and billing in Neo4j.

Some questions need suppliers, components, products, and open orders. The Fernway tables do not contain that catalog. New tables in the shared generator change the Postgres and MongoDB seeds.

## Decision

- `@dash/seed` has a Neo4j writer. It uses the same `generateDataset` output as the other writers.
- Each table row becomes a node. The label is `<domain>_<table>`. Dash reads it as `node.<label>`.
- A foreign key becomes a relationship. A second seed deletes the owned nodes and creates them again.
- The writer refuses a label that it does not own. A `dash_seed_manifest` node records the owned labels.
- Neo4j also stores a commerce graph. The other writers do not store it.
- The commerce graph is an implementation catalog for Fernway. A partner supplies a component. A package uses components. A customer orders packages. One customer is Wave Studios.
- Wave Studios links to the active Enterprise account with the highest MRR when that account is in the same database.
- The commerce graph is deterministic. It does not use the dataset size.
- The community image has one database. The test cluster uses that database for the adapter fixture too. The fixture script deletes every node when the container starts.
- Questions for the small seed at as-of `2026-11-01` are in [Neo4j seed questions](../neo4j-seed-questions.md).

## Consequences

- Postgres, MongoDB, and BigQuery keep the same tables and the same row counts.
- A Neo4j source can receive every domain when no earlier kind is configured.
- Sample data in the test database changes the fixture label list. Remove the sample data before adapter tests, or start the clusters again.
- The default query limit is 1000. The small seed has 1261 invoices, so an invoice query fills one page.

## Hosted Aura database

The Settings page gives each domain to the first source kind. Postgres and MongoDB take the domains when those sources exist. A seed from Settings writes those sources again. That seed does not fill Neo4j.

Use the Neo4j command for the hosted demo. The command writes every Fernway domain, the commerce graph, and the links between domains. The size is `small`. The as-of date is `2026-11-01`.

The command does not accept arguments. It reads only the Neo4j variables below. It does not connect to Postgres, MongoDB, or the app database.

Create the database and seed it:

1. Create an AuraDB Free instance.
2. Copy the `neo4j+s` URI, the user, and the password. Do not commit a real password. Write the URI as `neo4j+s://<id>.databases.neo4j.io`.
3. Open the repository settings on GitHub. Add these Actions secrets: `NEO4J_DEMO_URI`, `NEO4J_DEMO_USER`, and `NEO4J_DEMO_PASSWORD`.
4. Open the Actions tab.
5. Run the workflow `seed-neo4j-demo` on the `main` branch.
6. In the demo, add a Neo4j source. Set the name to `Neo4j Demo Corp`. Paste the same `neo4j+s` URI.

You can set `NEO4J_DEMO_DATABASE`. When you omit it, the database name is `neo4j`.

The scheme `neo4j+s` or `bolt+s` turns on TLS. The driver checks the server certificate. Do not use `neo4j+ssc` or `bolt+ssc`.

The workflow `neo4j-demo-keepalive` runs every day. Aura Free pauses an idle database after 72 hours. The workflow runs one read query, so the database stays awake. When the three secrets are absent, the workflow prints a warning and exits with status 0.

Run the same command on your computer:

```bash
NEO4J_DEMO_URI='neo4j+s://<id>.databases.neo4j.io' \
NEO4J_DEMO_USER='<user>' \
NEO4J_DEMO_PASSWORD='<password>' \
pnpm --filter @dash/seed seed:neo4j-demo
```

The log shows the host and the row counts. The log does not show the password or a URI that contains credentials.
