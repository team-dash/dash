# Data adapters

Each warehouse adapter is its own package under `packages/` and implements
`DataAdapter` from `@dash/core`. Postgres ships as `packages/postgres-adapter`
(`@dash/adapter-postgres`). MySQL ships as `packages/mysql-adapter`
(`@dash/adapter-mysql`). MariaDB ships as `packages/mariadb-adapter`
(`@dash/adapter-mariadb`). Snowflake ships as `packages/snowflake-adapter`
(`@dash/adapter-snowflake`). MongoDB ships as `packages/mongodb-adapter`
(`@dash/adapter-mongodb`). BigQuery ships as `packages/bigquery-adapter`
(`@dash/adapter-bigquery`). Databricks SQL ships as `packages/databricks-adapter`
(`@dash/adapter-databricks`). Amazon Redshift ships as `packages/redshift-adapter`
(`@dash/adapter-redshift`). Stripe ships as `packages/stripe-adapter`
(`@dash/adapter-stripe`). DynamoDB ships as `packages/dynamodb-adapter`
(`@dash/adapter-dynamodb`). IBM Db2 ships as `packages/db2-adapter`
(`@dash/adapter-db2`). Amazon OpenSearch ships as `packages/opensearch-adapter`
(`@dash/adapter-opensearch`). Amazon DocumentDB ships as `packages/documentdb-adapter`
(`@dash/adapter-documentdb`). SAP HANA ships as `packages/hana-adapter`
(`@dash/adapter-hana`). CockroachDB ships as `packages/cockroachdb-adapter`
(`@dash/adapter-cockroachdb`). Couchbase ships as `packages/couchbase-adapter`
(`@dash/adapter-couchbase`). Neo4j ships as `packages/neo4j-adapter`
(`@dash/adapter-neo4j`). Apache Cassandra ships as `packages/cassandra-adapter`
(`@dash/adapter-cassandra`). Oracle Database ships as `packages/oracle-adapter`
(`@dash/adapter-oracle`). ClickHouse ships as `packages/clickhouse-adapter`
(`@dash/adapter-clickhouse`). Elasticsearch ships as `packages/elasticsearch-adapter`
(`@dash/adapter-elasticsearch`).

## Shipping

| Package | Directory | Kind | Status |
| --- | --- | --- | --- |
| `@dash/adapter-postgres` | `packages/postgres-adapter` | `postgres` | MVP |
| `@dash/adapter-mysql` | `packages/mysql-adapter` | `mysql` | MVP |
| `@dash/adapter-mariadb` | `packages/mariadb-adapter` | `mariadb` | MVP |
| `@dash/adapter-hana` | `packages/hana-adapter` | `hana` | MVP |
| `@dash/adapter-snowflake` | `packages/snowflake-adapter` | `snowflake` | MVP |
| `@dash/adapter-mongodb` | `packages/mongodb-adapter` | `mongodb` | MVP |
| `@dash/adapter-bigquery` | `packages/bigquery-adapter` | `bigquery` | MVP |
| `@dash/adapter-databricks` | `packages/databricks-adapter` | `databricks` | MVP |
| `@dash/adapter-redshift` | `packages/redshift-adapter` | `redshift` | MVP |
| `@dash/adapter-stripe` | `packages/stripe-adapter` | `stripe` | MVP |
| `@dash/adapter-db2` | `packages/db2-adapter` | `db2` | MVP |
| `@dash/adapter-opensearch` | `packages/opensearch-adapter` | `opensearch` | MVP |
| `@dash/adapter-documentdb` | `packages/documentdb-adapter` | `documentdb` | MVP |
| `@dash/adapter-cockroachdb` | `packages/cockroachdb-adapter` | `cockroachdb` | MVP |
| `@dash/adapter-couchbase` | `packages/couchbase-adapter` | `couchbase` | MVP |
| `@dash/adapter-neo4j` | `packages/neo4j-adapter` | `neo4j` | MVP |
| `@dash/adapter-cassandra` | `packages/cassandra-adapter` | `cassandra` | MVP |
| `@dash/adapter-oracle` | `packages/oracle-adapter` | `oracle` | MVP |
| `@dash/adapter-clickhouse` | `packages/clickhouse-adapter` | `clickhouse` | MVP |
| `@dash/adapter-dynamodb` | `packages/dynamodb-adapter` | `dynamodb` | MVP |
| `@dash/adapter-elasticsearch` | `packages/elasticsearch-adapter` | `elasticsearch` | MVP |

The web app does not ship a built-in sample adapter. To get realistic data in
development, seed the configured sources from **Settings** (see the README).
The seed writers are in `packages/seed`: Postgres, MongoDB, BigQuery, Neo4j, Oracle, MySQL, and Snowflake. Put a
new writer in `packages/seed/src/writers` and add its kind to `SEEDABLE_KINDS`.
A MySQL source stores each domain in a database named `fernway_<domain>`. The manifest is in that database.
The writer does not change `mysql`, `sys`, `information_schema`, or `performance_schema`.
A Snowflake source stores each domain in a schema named `fernway_<domain>` in the saved database. Dash queries `fernway_<domain>.<table>`. See [ADR 0026](adr/0026-snowflake-demo-seed.md).
An Oracle source stores each table as `fernway_<domain>_<table>` in the connected schema.
The rows match the other writers for the same seed. See [ADR 0024](adr/0024-oracle-demo-seed.md).
Neo4j stores the same domains as nodes and relationships. It also stores a commerce
graph that the other writers do not store. The questions are in
[Neo4j seed questions](neo4j-seed-questions.md).

A structured Neo4j query reads one label or one relationship type. A relationship
row also has the start node id, the start labels, the end node id, and the end
labels. For a path or a group, set `statement` to read-only Cypher. `query_data`
accepts that statement. A live chart stores it and runs it again. The adapter
rejects a write. It returns at most 10000 rows. See the
[Neo4j adapter README](../packages/neo4j-adapter/README.md).

## Testing

Postgres, MySQL, MariaDB, MongoDB, BigQuery, Databricks SQL, Redshift, Stripe, OpenSearch, DocumentDB, CockroachDB, Couchbase, Neo4j, Cassandra, Oracle, ClickHouse, DynamoDB, and Elasticsearch adapter tests run against the local clusters in `docker-compose.test.yml`.

IBM Db2 adapter tests run in process. The community image `icr.io/db2_community/db2` does not fit this CI job. The image needs about 7 GB of disk and about 4 GB of memory. The container needs privileged mode. The first start takes several minutes.

Dataset export tests also run in process. A live export test needs the variables in the Export section.

SAP HANA has no service in that file. SAP HANA Express is too large for CI. `@dash/adapter-hana` tests use a fake driver. Dataset export tests use a fake driver. A live export test needs the variables in the Export section.

```bash
pnpm test:services:start
pnpm test
pnpm test:services:stop
```

`@dash/merge` joins Postgres with MongoDB, MySQL with Postgres, and MongoDB with ClickHouse. Those tests create the database `merge_cross` and drop it at the end. They do not change the fixture tables. Start the clusters before `pnpm --filter @dash/merge test`. A strict number key accepts decimal text. ClickHouse integer, float, decimal, and date names map to a type family.

Postgres listens on `127.0.0.1:54329` (`dash` / `dash`, database `dash`).
MySQL listens on `127.0.0.1:33029` (`dash` / `dash`, database `dash`).
MariaDB listens on `127.0.0.1:33039` (`dash` / `dash`, database `dash`).
MongoDB listens on `127.0.0.1:27029` (`dash` / `dash`, database `dash`, auth
database `admin`). Databricks SQL listens on `http://127.0.0.1:14439` (token
`dash`, warehouse `dash`, catalog `dash`, schema `analytics`). The Redshift
stand-in listens on `127.0.0.1:54399`
(`redshift://dash:dash@127.0.0.1:54399/dash`). Stripe listens on
`http://127.0.0.1:12119`. OpenSearch listens on `http://127.0.0.1:9209`. Elasticsearch listens on
`http://127.0.0.1:9219` (`dash` / `dash_test`). Dataset export tests use the `elastic` user. The user `dash` cannot create an index.
The DocumentDB stand-in listens on
`127.0.0.1:27099` (`mongodb://dash:dash@127.0.0.1:27099/dash?authSource=admin`, TLS).
Amazon DocumentDB has no local image. The stand-in speaks the MongoDB wire protocol.
CockroachDB listens on `127.0.0.1:26229`
(`dash` / `dash`, database `dash`). The CA file is
`/tmp/dash-test-cockroach-certs/ca.crt`. Couchbase listens at
`couchbase://dash:dashdash@127.0.0.1:11299/dash?scope=analytics&network=external`.
Neo4j listens at `bolt://neo4j:dash@127.0.0.1:17687` (database `neo4j`).
Cassandra listens on `127.0.0.1:39042`
(`dash` / `dash`, keyspace `dash`, local data center `datacenter1`).
Oracle listens on `127.0.0.1:15219`
(`oracle://dash:Dash_test1@127.0.0.1:15219/FREEPDB1`). ClickHouse listens on
`http://127.0.0.1:18123`
(`clickhouse://dash:dash@127.0.0.1:18123/dash?ssl=false`). DynamoDB Local listens on `http://127.0.0.1:8009`
(access key `dash`, secret `dashsecret`, region `us-east-1`). Dataset export tests use a second DynamoDB Local cluster on `http://127.0.0.1:8019`. The adapter tests stay on port 8009. The root README lists the
environment overrides. When an
engine can run locally, add it to that Compose file and point the package
tests at it.

Oracle mutual TLS uses a wallet. Download the wallet from the Autonomous Database console. Use the file `ewallet.pem`. Dash stores the PEM text and the wallet password with the other secrets.

The adapter passes the PEM text to node-oracledb. The property name is `walletContent`. A wallet uses TLS. An omitted port uses 1522. One-way TLS keeps the current host rules.

## MySQL TLS

The MySQL adapter checks the server certificate when SSL is on. Put a PEM CA certificate in `sslCa` to trust a private CA. That certificate replaces the default trust store. Dash stores the PEM with the other connection secrets. The API summary does not return the PEM. Dataset export uses these same TLS options.

Set `sslAcceptSelfSigned` to true to skip the certificate check. This option is less secure. The default is false. The form shows the option only when SSL is on. Paste a PEM file or upload one. The driver does not use an IP address as a TLS server name.

A URI can set `ssl-mode` or `sslMode`. `REQUIRED` and `PREFERRED` encrypt the session and skip the check. `VERIFY_CA` checks the certificate chain. `VERIFY_IDENTITY` checks the chain and the host name. `ssl=true` checks the host name. The form checkbox overrides `REQUIRED` when you clear it.

## Export

`@dash/export` writes a dataset to a destination. The Datasets tab calls `exportWorkspaceDataset`. A model tool can call `exportTabularDataset` with no UI. Both functions return an `ExportReport` with the destination, the table, the row count, and the error text.

The default mode is `create`. `replace` deletes existing rows only when `confirmReplace` is true. The model sets that flag only after the user agrees.

A merge result from `executeMerge` or `streamMerge` has `schema` and `rows`. `datasetFromMerge` accepts that shape. The output type `number` becomes a decimal. A `date` value with a time becomes a timestamp.

| Kind | Export | Object |
| --- | --- | --- |
| `postgres` | Yes | table |
| `mysql` | Yes | table |
| `mariadb` | Yes | table |
| `bigquery` | Yes | table |
| `redshift` | Yes | table |
| `cockroachdb` | Yes | table |
| `mongodb` | Yes | collection |
| `documentdb` | Yes | collection |
| `snowflake` | Yes | table |
| `databricks` | Yes | table |
| `stripe` | No | Stripe is read-only. Dash cannot export a dataset to Stripe. |
| `db2` | Yes | table |
| `hana` | Yes | table |
| `opensearch` | Yes | index |
| `couchbase` | Yes | collection |
| `neo4j` | Yes | node |
| `cassandra` | Yes | table |
| `oracle` | Yes | table |
| `clickhouse` | Yes | table |
| `dynamodb` | Yes | table |
| `elasticsearch` | Yes | index |

An unsupported adapter returns code `export_unsupported` and the reason in the table. Dash does not write. A kind with no writer is not supported.

### Snowflake

A Snowflake export writes a table in the saved database. The writer sends SQL through the Snowflake SQL API. Create makes a new table. Append adds rows when the columns match. Replace writes a new table, drops the old table, and renames the new table.

The role needs USAGE on the warehouse and the database. The role needs CREATE SCHEMA when the target name has a schema. The role needs CREATE TABLE, INSERT, SELECT, and DROP on the schema. The writer does not create a warehouse.

### Neo4j

Dash writes one node for each dataset row. The node label is the target name. A query reads those nodes with the resource `node.<label>`.

Each column is one property. The property name matches the column name. Dash omits a null property. Neo4j does not store null.

Dash stores each value with these rules:

- A safe integer is an integer.
- A larger integer is text.
- A decimal is text.
- A boolean is a boolean.
- A date is text. The text has the form `YYYY-MM-DD`.
- A timestamp is text. The value uses UTC.
- JSON is text.

Do not add a schema to the target name. The connection selects the database. An empty dataset does not create a label. Replace removes every node with that label. Replace also removes the relationships of those nodes.

### Oracle

Dash writes one table. Dash stores the table name in uppercase. Dash stores each column name in uppercase. The Oracle adapter quotes that uppercase name, so `orders` matches the table.

Dash uses these column types:

- Text uses `CLOB`.
- JSON uses `CLOB`. The column comment is `dash:json`.
- An integer uses `NUMBER(38, 0)`.
- A decimal uses `NUMBER`.
- A boolean uses `BOOLEAN`.
- A date uses `DATE`.
- A timestamp uses `TIMESTAMP WITH TIME ZONE`.

Dash rejects an empty string. Oracle stores an empty string as null. A schema in the target name is the Oracle owner. Create that owner before the export. Dash does not create the owner.

### Databricks

A Databricks export writes a table in the saved catalog. The writer sends SQL through the Statement Execution API. Create makes a new table. Append adds rows when the columns match. Replace writes a new table, drops the old table, and renames the new table.

The token needs CAN USE on the SQL warehouse. The token needs USE CATALOG and USE SCHEMA. The token needs CREATE TABLE, SELECT, MODIFY, and DROP on that schema. The token needs CREATE SCHEMA when the target name has a schema. The writer does not create a warehouse or a catalog.

An integer column is `BIGINT`. A decimal column is `DECIMAL(38, 9)`. JSON is `STRING`. The column comment is `dash:json`. A timestamp column is `TIMESTAMP_NTZ`. The table uses Delta.

CI does not run a live Databricks export test. Set `DATABRICKS_HOST`, `DATABRICKS_HTTP_PATH`, `DATABRICKS_TOKEN`, `DATABRICKS_CATALOG`, and `DATABRICKS_SCHEMA` to run it. `DATABRICKS_API_ENDPOINT` is optional.

### DynamoDB

A DynamoDB export writes a table in the saved region. Each row is one item. The key attribute is `dash_key`. The attribute `dash_schema` stores the column types. Create makes a new table. Append adds items when the columns match. Replace writes a new table, deletes the old table, and copies the items.

A target name has no schema. DynamoDB has no schema. The name needs 3 to 255 characters. The principal needs `CreateTable`, `DeleteTable`, `DescribeTable`, `Scan`, and `BatchWriteItem` on the table.

The adapter reads the items back. A string, a date, and a timestamp are strings. A boolean is a boolean. JSON is a map or a list. A decimal comes back as a number when JavaScript can store it.

### Elasticsearch and OpenSearch

Dash writes one index for each dataset. The index name is the target name. Use lowercase letters, digits, `_`, and `-`. Start the name with a letter. Do not add a schema to the target name.

The index has no replica. One node can store the index. Add replicas after the export when the cluster has more nodes.

Dash uses these field types:

- Text uses `keyword`.
- JSON uses `keyword`. The value is JSON text.
- An integer uses `long`. Dash rejects a value that does not fit in `long`.
- A decimal uses `double`.
- A boolean uses `boolean`.
- A date uses `date`.
- A timestamp uses `date`.

Dash omits a null field. A search index does not store null.

Create makes a new index. Append adds documents when the field names match. Replace writes a new index, deletes the old index, and copies the rows. Replace deletes the old index only after the new index has the rows.

The Elasticsearch user needs `create_index`, `write`, `delete_index`, and `view_index_metadata` on the index. The local user `dash` cannot create an index. The export test uses the `elastic` user. OpenSearch needs permission to create, write, and delete the index. The local test cluster does not use the security plugin.

### Couchbase

Dash writes one collection for each dataset. The collection is in the saved bucket. An omitted schema uses the scope from the connection. A schema in the target name selects that scope. Dash does not create the scope.

Each column is one field. Dash stores null. A decimal stays text. JSON stays a JSON value. An integer is a number. A boolean is a boolean. A date is text. A timestamp is text.

Create makes a new collection and a primary index. Append adds documents when the field names match. Replace writes a new collection, drops the old collection, and writes the rows again. Replace drops the old collection only after the new collection has the rows.

The user needs permission to create a collection and to write documents. The local test uses a bucket named `dash_export`. That bucket is not the fixture bucket.

### ClickHouse

Dash writes one MergeTree table in the saved database. A schema in the target name is another database. Dash creates that database when it is missing. The HTTP interface writes the rows. The read adapter can select them.

Dash uses these column types:

- Text uses `String`.
- JSON uses `String`. The column comment is `dash:json`.
- An integer uses `Int64`.
- A decimal uses `Decimal(38, 9)`.
- A boolean uses `Bool`.
- A date uses `Date`.
- A timestamp uses `DateTime64(3, 'UTC')`.

Create makes a new table. Append adds rows when the columns match. Replace writes a new table, swaps it with the old table, and drops the old table. A failed append can leave rows from an earlier batch. Dash does not write to the `system` database.

The adapter reads `Int64` as a JSON number. A value above 9007199254740991 can change.

### Cassandra

Dash writes one table in the saved keyspace. A schema in the target name is a keyspace. Dash creates that keyspace when the saved keyspace has a replication map. Create the keyspace first when the connection has no keyspace.

The first column that does not accept null is the partition key. A later row with the same key replaces the earlier row. Dash rejects two rows with the same key in one export. Dash rejects a dataset when every column accepts null.

Dash uses these column types:

- Text uses `text`.
- JSON uses `text`.
- An integer uses `bigint`.
- A decimal uses `decimal`.
- A boolean uses `boolean`.
- A date uses `date`.
- A timestamp uses `timestamp`.

Create makes a new table. Append adds rows when the columns match. Replace writes a new table and then copies the rows to the original name. A failed append can leave rows from an earlier batch. Cassandra cannot rename a table. Dash does not write to a system keyspace.

The adapter returns a `bigint` as text. The adapter returns a `decimal` as text. The adapter returns a timestamp as UTC text.

### Db2

Dash writes one table. Dash quotes the table name and each column name. The name keeps its case. The Db2 adapter quotes the same name, so a query can read the table.

Dash uses these column types:

- Text uses `CLOB`.
- JSON uses `CLOB`. The column comment is `dash:json`.
- An integer uses `BIGINT`.
- A decimal uses `DECIMAL(31, 9)`.
- A boolean uses `BOOLEAN`.
- A date uses `DATE`.
- A timestamp uses `TIMESTAMP`. Dash stores the UTC time with no zone.

The schema must exist before the export. Dash does not create a schema. Dash does not write a system schema. Set the connection schema when the target name has no schema. Dash then writes in that schema.

Use the schema name that introspection returns. An unquoted Db2 schema is uppercase.

The database must be Db2 11.5 or a newer release. That release has the `BOOLEAN` type.

A live test is `packages/export/src/db2.integration.test.ts`. CI does not run it. The test runs when these variables are set:

- `DB2_HOST`
- `DB2_DATABASE`
- `DB2_USER`
- `DB2_PASSWORD`

`DB2_PORT`, `DB2_SCHEMA`, and `DB2_SSL` are optional. The default port is 50000. Set `DB2_SSL` to `true` for TLS.

The user needs `CREATE TABLE`, `INSERT`, `SELECT`, `DROP`, `RENAME`, and `COMMENT` on the schema. The user needs `SELECT` on `SYSCAT.TABLES` and `SYSCAT.COLUMNS`. The test creates tables named `exp_<hex>`. It then drops those tables.

### SAP HANA

Dash writes one table. Dash quotes the table name and each column name. The name keeps its case. The SAP HANA adapter quotes the same name, so a query can read the table.

Dash uses these column types:

- Text uses `NCLOB`.
- JSON uses `NCLOB`. The column comment is `dash:json`.
- An integer uses `BIGINT`.
- A decimal uses `DECIMAL(38, 9)`.
- A boolean uses `BOOLEAN`.
- A date uses `DATE`.
- A timestamp uses `TIMESTAMP`. Dash stores the UTC time with no zone.

The schema must exist before the export. Dash does not create a schema. Dash does not write a system schema. Set the connection schema when the target name has no schema. Dash then writes in that schema.

A live test is `packages/export/src/hana.integration.test.ts`. CI does not run it. The test runs when these variables are set:

- `HANA_HOST`
- `HANA_USER`
- `HANA_PASSWORD`

`HANA_PORT`, `HANA_DATABASE`, `HANA_SCHEMA`, `HANA_ENCRYPT`, and `HANA_VALIDATE_CERTIFICATE` are optional. The default port is 30015. Encrypt defaults to on. Set `HANA_ENCRYPT` to `false` for a server that has no TLS.

The user needs `CREATE TABLE`, `INSERT`, `SELECT`, `DROP`, `RENAME`, and `COMMENT` on the schema. The user needs `SELECT` on `SYS.TABLES` and `SYS.TABLE_COLUMNS`. The test creates tables named `exp_<hex>`. It then drops those tables.

## Adding an adapter

1. Create `packages/<name>-adapter` with a `package.json` that depends on `@dash/core`.
2. Implement `DataAdapter` (`testConnection`, `introspectSchema`, `query`, `close`).
3. Compile structured `AdapterQuery` values with bound parameters — never
   interpolate identifiers or literals from the client without validation.
4. Register the factory in `packages/web/src/server/adapters/registry.ts`.
5. When the engine can run locally, add it to `docker-compose.test.yml` and
   run the adapter tests against that cluster.
6. Check the new item off in the root README feature checklist.
