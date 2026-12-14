# ADR 0024: Oracle demo seed

## Status

Accepted

## Context

[ADR 0010](0010-dev-seed-data-sources.md) stores the Fernway sample company in Postgres, MongoDB, and BigQuery. [ADR 0023](0023-neo4j-demo-seed.md) stores the same rows in Neo4j. Dash can also read Oracle. The same rows in Oracle let a developer compare the sources.

The hosted database is Oracle Autonomous Database. The tier is Always Free. The client connects with TCPS and a wallet. The wallet file is `ewallet.pem`. This demo uses region `us-sanjose-1`. The command does not store that region.

## Decision

- `@dash/seed` has an Oracle writer. It uses the same `generateDataset` output as the other writers.
- Each table name is `fernway_<domain>_<table>`. The table is in the connected schema. Oracle stores an unquoted name in uppercase. The Oracle adapter quotes that uppercase form. A query for `fernway_app_accounts` reads `FERNWAY_APP_ACCOUNTS`.
- The adapter lists tables in the current schema. The seed tables are in that schema. They appear in the schema list.
- A `fernway_<domain>_dash_seed_manifest` table lists the owned tables. A second run drops only those tables. It then loads them again.
- The writer does not drop a table that the manifest does not list. It does not drop another schema.
- A string column is `VARCHAR2(4000 CHAR)`. A longer string is `CLOB` when the column is not a key. JSON is `CLOB`. An integer is `NUMBER(10)`. A decimal is `NUMBER(18, scale)`.
- A date is `DATE`. A timestamp is `TIMESTAMP WITH TIME ZONE`.
- Oracle 23ai stores a boolean as `BOOLEAN`. An older release stores it as `NUMBER(1)`.
- The writer inserts with `executeMany`. One batch holds 400 rows. The writer commits the manifest before the load. It commits again after the load.
- Oracle commits each DDL statement. A failed load can leave some tables empty. The next run sees the manifest and loads the domain again.
- The command `seed:oracle-demo` writes every domain. The size is `small`. The as-of date is `2026-11-01`. It does not read arguments. It does not connect to Postgres, MongoDB, or the app database.
- The writer uses node-oracledb Thin mode. It passes the PEM text as `walletContent`. It does not set a wallet directory.

## Consequences

- Postgres, MongoDB, BigQuery, and Neo4j keep the same tables and the same row counts.
- An Oracle source can receive a domain when no earlier kind is configured. All sources gives Oracle the Product database when Oracle wins no domain.
- The resource name in Dash is `fernway_<domain>_<table>`. The name has no schema prefix.
- Oracle cannot store an empty string. The generator does not emit one.

## Hosted database

Create the database, then seed it:

1. Create an Autonomous Database instance. Use the Always Free tier. Use region `us-sanjose-1` for this demo. Download the wallet. Use the file `ewallet.pem`.
2. Set these variables for the command below.
   - `ORACLE_DEMO_HOST` is the database host. Do not include a port.
   - `ORACLE_DEMO_SERVICE_NAME` is the service name from the wallet.
   - `ORACLE_DEMO_USER` is `ADMIN`.
   - `ORACLE_DEMO_PASSWORD` is the admin password.
   - `ORACLE_DEMO_WALLET_PEM` is the full text of `ewallet.pem`.
   - `ORACLE_DEMO_WALLET_PASSWORD` is the wallet password.
3. You can also set `ORACLE_DEMO_PORT`. When you omit it, the port is `1522`.
4. Run the command below on your computer.
5. In Dash, add an Oracle source. Set the name to `Oracle Demo Corp`.
6. Set the host, the port `1522`, and the service name. Set the user to `ADMIN`. Turn TLS on. Paste `ewallet.pem` and the wallet password.

Do not commit a password, a wallet, or a host name. The log shows the host and the row counts. The log does not show the password or the wallet.

Run the command on your computer:

```bash
ORACLE_DEMO_HOST='<host>' \
ORACLE_DEMO_SERVICE_NAME='<service>' \
ORACLE_DEMO_USER='ADMIN' \
ORACLE_DEMO_PASSWORD='<password>' \
ORACLE_DEMO_WALLET_PEM='<pem>' \
ORACLE_DEMO_WALLET_PASSWORD='<wallet password>' \
pnpm --filter @dash/seed seed:oracle-demo
```

The PEM value is the file text. Keep the line breaks.
