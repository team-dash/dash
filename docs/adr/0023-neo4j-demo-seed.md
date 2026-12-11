# ADR 0023: Neo4j demo seed

## Status

Accepted

## Context

[ADR 0010](0010-dev-seed-data-sources.md) stores the Fernway sample company in Postgres, MongoDB, and BigQuery. The Neo4j adapter can read one label or one relationship type. A graph of the same rows lets a developer browse accounts, users, plans, and billing in Neo4j.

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
