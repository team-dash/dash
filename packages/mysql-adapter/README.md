# @dash/adapter-mysql

MySQL adapter for Dash. Implements `DataAdapter` from `@dash/core`.

Structured queries compile to parameterized SQL (`?` placeholders). Resource and column names are backtick-quoted after identifier validation — client input is never concatenated into SQL. `like` uses `COLLATE utf8mb4_bin` so it stays case-sensitive on the default `ai_ci` collation. `ilike` compiles to `LOWER(column) LIKE LOWER(?)` because MySQL has no `ILIKE`. The adapter reads a connection URI in this process. The driver receives the host, the port, the user, the password, the database, and the TLS options.

## TLS

The adapter checks the server certificate when SSL is on. Set `sslCa` to a PEM CA certificate to trust a private CA. That certificate replaces the default trust store. Dash stores the PEM with the other connection secrets. The API summary does not return the PEM. The driver does not use an IP address as a TLS server name.

Set `sslAcceptSelfSigned` to true to skip the certificate check. This option is less secure. The default is false. TLS stays at version 1.2 or later. Dataset export uses these same options.

A URI can set `ssl`, `ssl-mode`, or `sslMode`. `REQUIRED` and `PREFERRED` encrypt the session and skip the check. `VERIFY_CA` checks the certificate chain. `VERIFY_IDENTITY` checks the chain and the host name. `ssl=true` checks the host name.

An explicit `sslAcceptSelfSigned: false` keeps the host check when the URI says `REQUIRED`. The form shows the CA field and the self-signed option only when SSL is on. Paste a PEM file or upload one.

## Tests

Adapter tests connect to the local MySQL cluster. SQL compilation tests stay in-process and assert the parameterized statement before it is sent.

```bash
pnpm test:services:start
pnpm --filter @dash/adapter-mysql test
```

Default URL: `mysql://dash:dash@127.0.0.1:33029/dash`. Fixture tables `orders`, `revenue`, and `metrics`, plus the `paid_orders` view, are created by `docker/mysql/init`.
