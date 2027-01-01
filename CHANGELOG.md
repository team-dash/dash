# Changelog

All notable changes to Dash are documented here.

## Unreleased

### Added

- One Dash server can hold many organizations, in one database. There is no switch for one organization.
  Each organization has its own encryption key and connection pools.
  `pnpm org create` creates an organization. An administrator can remove a member.
  See [ADR 0048](docs/adr/0048-multi-tenancy.md), [ADR 0049](docs/adr/0049-one-database.md), and [Organizations](README.md#organizations).
- A System Admin creates, suspends, and deletes organizations at `/system`. Each organization has limits.
  A System Admin must join an organization to see its data, and its admins see that.
  `SETUP_TOKEN` opens the page that creates the first System Admin, and `POST /api/setup` does the same for a script.
  See [System Admins](README.md#system-admins).
- The sidebar shows the name of the organization.
- `pnpm org change-secret` protects the saved connections with a new `DASH_SECRET`. See [A new DASH_SECRET](README.md#a-new-dash_secret).
- Dash sends invitations, address confirmations, and password reset links by email. See [Email](README.md#email).
- `DASH_SCHEDULER` lets an external scheduler start the refresh work. See [Scheduler](README.md#scheduler).
- ADR 0047 records the Cloud MCP gateway for Phase 3.
  The gateway MCP URL is `/api/cloud/gateway/mcp/` on the Cloud site.
  The gateway stays off unless `DASH_CLOUD_INSTANCES` and `DASH_CLOUD_GATEWAY` are both `true`.
  An MCP client uses OAuth 2.1 with PKCE S256.
  Each grant binds one instance and one workspace.
  The gateway never forwards the Cloud access token to a customer container.
  See [ADR 0047](docs/adr/0047-cloud-mcp-gateway.md) and [Cloud gateway for agents](docs/agents/cloud-gateway.md).
- ADR 0046 records Cloud instance operations for Phase 2.
  The owner page `/account/instances/` lists each instance when `DASH_CLOUD_INSTANCES` is `true`.
  One organization can own more than one instance, up to `DASH_CLOUD_MAX_INSTANCES_PER_ORG`.
  Delete is a soft delete with a typed hostname and a grace period.
  A released hostname stays unavailable.
  Backup and restore use a storage interface with an integrity check.
  The R2 adapter stays off unless each R2 value is set.
  Upgrade and rollback go through the provider interface.
  Cloud MCP tools live at `POST /api/cloud/mcp/`.
  See [ADR 0046](docs/adr/0046-cloud-instance-operations.md) and [Cloud instance tools](docs/agents/cloud-instance-tools.md).
- The website has a waitlist at `/waitlist/`. The form asks for an email. Name, company, and note are optional. Dash stores each submit in the MongoDB collection `waitlist`.

### Changed

- A finished refresh job expires after 14 days, a history record after 90 days, and an audit record after 365 days.
- The timers for refresh work open only the organizations that have work.
- `EMAIL_FROM` replaces `AUTH_EMAIL_FROM` in the app and on the website. The website Worker still accepts the old name.
- Dash does not start on a database of an earlier version, and does not change it. Use an empty database. There is no automatic upgrade.
- A production server needs `DASH_PUBLIC_URL`, `RESEND_API_KEY`, `EMAIL_FROM`, and `DASH_TRUST_PROXY`.
- A person needs an invitation to get an account. The `/register` page is only for the owner of a managed instance.
- In production, a data source cannot use a private or local address. A System Admin can open a private network for one organization.
- The app does not offer SAP HANA, Couchbase, and Db2 sources. Their native drivers open connections that Dash cannot check.
- `demo.dash.io` holds many organizations. It starts with an empty database.
- Dash Cloud lists 5 compute hours on Free, 40 hours on Pro, and 300 hours on Business. The prices and the plan names stay the same. The Free, Pro, and Business buttons open the waitlist. The Enterprise button stays Contact us. See [ADR 0019](docs/adr/0019-dash-cloud-plans-and-prices.md).
- The website closes public account creation. A visitor joins a waitlist. The waitlist stores the email and the optional name, company, and note in MongoDB. Existing accounts can still sign in. The website Worker pins the Cloudflare client address for the waitlist limit.
- The privacy policy describes the stored refresh records, the agent credentials, and the Data Analyst and Data Management roles.
- The privacy policy describes waitlist submits. Dash stores the email and the optional fields to contact the person about access.

### Fixed

- The first start on an empty database is faster. Dash creates the indexes of each collection with one command.
- `pnpm dev` starts again. The development server no longer puts the native DuckDB file in its dependency bundle.
- The schema route returns a stable error when a schema read fails for a readable source.
  The response has no host, credential, or connection string.
  The server log keeps a sanitized reason.
- Couchbase export waits up to 45 seconds for the index. The previous wait of 20 seconds failed on a loaded CI runner.
- A refresh uses the source rules of the dataset workspace.
- A refresh can use a source that the dataset owner can query in the owner personal workspace.
- A refresh can use a source that the dataset owner can query in the source workspace.
- A refresh can use a sample source that the dataset owner can query in the sample workspace.
- A source lookup miss stores the source id, the field, the owner result, and the scopes.
- An admin owner refresh can use a source with no owner.
- An admin personal workspace can refresh a dataset whose sources have no owner.
- A refresh re-checks the dataset owner at run time.
- A job cannot use a source that the dataset owner cannot query.
- A failed job and a failed history row store `errorStage`.
- A workspace audit read includes the system boot row for `refresh_execution`.
- The first refresh check writes that boot row when the demo gates hold.
- A concurrent boot write keeps one settings document and one audit row.

### Added

- ADR 0038 through ADR 0042 record the Dash Cloud architecture validation.
  `docs/cloud/validation-summary.md` lists each plan assumption as confirmed, changed, or unknown.
  The README architecture list links to those notes.
- ADR 0043 records the Phase 1 Cloud instance registry, provision runner, and owner invite.
  `DASH_CLOUD_INSTANCES` stays off by default.
  A managed instance uses a single-use owner invite in place of public first-admin registration.
  Dash Cloud uses Cloudflare Containers only.
  Each instance host is a generated slug under `DASH_CLOUD_BASE_DOMAIN`.
- ADR 0038, ADR 0039, ADR 0040, ADR 0042, and the validation summary mark the Cloud Run, Cloud NAT, custom-domain, and Cloudflare for SaaS notes as superseded.
- The demo Worker `dash-development` sets `DASH_REFRESH_EXECUTION` to `true`.
- At boot, the demo host upserts `settings` document `refresh_execution`.
- The boot write stores one audit row with actor `system`.
- Local and non-demo hosts keep the switch off. See [ADR 0044](docs/adr/0044-demo-refresh-execution.md).

### Fixed

- Security: the lockfile resolves `ws` 8.23.4 in place of 8.23.1. `miniflare` 5.20261127.1-beta requires `ws` 8.21.0, so the override replaces only that version. `happy-dom` 21.0.4 accepts `ws` `^8.21.0`. Release 8.23.4 fixes CVE-2026-162250, CVE-2026-162251, CVE-2026-162252, and CVE-2026-162253.
- `wrangler` pulls one `ws` copy through `miniflare`. Test code pulls the other copy through `happy-dom`. npm published 8.23.4 on 2026-12-18, and the 7-day cooldown applies. This change adds no exclude.
- A multi-source refresh succeeds when the stored output schema and the live source sample disagree on a nullable flag.
- A refresh keeps the stored dataset columns. A name or type family change stops with `schema_drift`.
- A failed refresh stores a safe stage and message on the job, the history row, and the audit row. The message has no host, URI, credential, or row value.
- A failed refresh job ends in `failed`. A timeout retry waits at least 30 seconds.
- `lastRefreshAt` moves only after a successful refresh. `lastRunAt` still records the schedule attempt.
- A failed history row has `rowCount` null and `snapshotId` null. A successful row stores both values.
- The boot write stores one audit row with actor `system`. A workspace audit read stays in that workspace.
- Refresh list, schema hash, and dependency map reads now use the caller workspace visibility rules.
- Security: `mysql2` is 3.27.0 in place of 3.24.6. Release 3.25.0 fixes CVE-2026-139877. The flaw is SQL injection when the server uses `NO_BACKSLASH_ESCAPES`. `@dash/export`, `@dash/adapter-mysql`, `@dash/web`, `@dash/merge`, and `@dash/seed` now depend on the new release. npm published 3.27.0 on 2026-12-15, and the 7-day cooldown applies. This change adds no exclude.
- `add_chart_widget` and the dashboard REST writes refuse a data source from another workspace. The result is the same as a missing source.

### Added

- `docs/refresh/operating-cost-assessment.md` separates agent costs from platform costs. Platform-funded AI inference is zero. The free tick stays the default scheduler path.
- The cost note cites each code limit with a file and a line.
- The lease note states the workspace cap, the dataset cap, and the source cap.
- `docs/refresh/production-readiness.md` is the checklist for the refresh switch, the scheduler, the monitor steps, the rollback, and the leftover stored data.
- `docs/agents/refresh-tools.md` is the vendor-neutral refresh tool guide. The Data Manager prompt lists the final tools.
- `docs/refresh/dod-test-matrix.md` maps each item in the refresh Definition of Done to a test. Phase 9 adds the isolation sweep and the end-to-end tests that were absent.
- The Refresh page shows agent credentials, schedules, jobs, schema drift, dependents, and audit rows for the current workspace. Viewers and Data Analysts see a read-only page. See [ADR 0037](docs/adr/0037-refresh-page.md).
- `GET /api/refresh/page` returns the Refresh page model. `GET /api/refresh/audit` accepts optional `page` and `pageSize`. The page model omits a dependent that the caller cannot see. `auditPageSize` is at most 100.
- Dash queues refresh jobs with a dedupe key, a lease claim, backoff, and a last good snapshot. See [ADR 0036](docs/adr/0036-refresh-jobs.md).
- `get_refresh_audit` returns the append-only refresh audit. Data Analyst can read it.
- Dash stores dataset refresh schedules with a time zone and a next UTC run. The minimum interval is 15 minutes. A cron minute step must keep the wrap gap at 15 minutes or more. An interval above 60 minutes uses epoch-aligned slots. See [ADR 0035](docs/adr/0035-refresh-schedules.md).
- `POST /api/refresh/tick` needs the Data Management role and write scope. An in-process scan advances due schedules.
- `docs/agents/data-manager-onboarding.md` describes how to connect a Data Manager, choose a role, and hand off prompt version 2.
- Dash stores hashed agent credentials in `agent_credentials`. The user picks Data Analyst or Data Management. A missing role is Data Analyst. MCP and REST enforce the role. See [ADR 0034](docs/adr/0034-agent-roles-and-credentials.md).
- Each dataset has `auto_refresh_on_source_update`. The default is false. A missing field reads as false.
- A source update queues only a dataset with the flag on. The dataset keeps its current snapshot when the flag is off.
- Manual refresh and a dataset schedule ignore the flag.
- MCP and REST expose `get_refresh_policies` and `update_dataset_refresh_settings`. See [ADR 0033](docs/adr/0033-auto-refresh-on-source-update.md).
- Dash stores a SHA-256 schema hash for each source and each dataset in `schema_snapshots`. Dash stores workspace dependency edges in `dependency_edges`. Four detectors report schema, data, dataset definition, and chart config change. MCP and REST expose `inspect_schema`, `get_schema_hash`, `get_dependency_map`, and `validate_dependencies`. The OpenAPI 3.1 document is `docs/openapi/refresh-v1.yaml`. See [ADR 0032](docs/adr/0032-schema-hash-and-dependency-map.md).
- ADR 0030 and `docs/refresh/agent-refresh-design.md` record the agent refresh architecture, storage, jobs, tools, and later phases. `docs/agents/data-manager-prompt.md` is the version 1 Data Manager prompt.
- `docs/refresh/agent-refresh-audit.md` records the current connections, datasets, MCP tools, auth, jobs, and storage. Later refresh phases can reuse those modules.
- The Datasets page can build a dataset from connected sources. You pick each source, then join or union. The page shows a preview, the quality panel, and the fan-out guard. Save uses the dataset import. See [ADR 0029](docs/adr/0029-dataset-builder.md).
- A join key can use `keyNormalize`. `trim` removes space at the ends. `lower` compares lower case. Dash applies trim, then lower. The memory engine and the DuckDB engine use the same key text.
- `suggest_join_keys` ranks join keys from the schema and a sample. The score uses the column names, the type families, and the sampled values. The result is JSON. An error has a stable `code` and a `message`. The reference is [Merge tools for agents](docs/agents/merge-tools.md).
- `@dash/merge` can join or stack rows in DuckDB (`@duckdb/node-api` 2.0.1-r.1). DuckDB runs in the process and does not read a new source. `auto` uses DuckDB above 10000 input rows, and `engine` can force `memory` or `duckdb`. The output cap stays 100000 rows. The memory limit is 256MB and the spill limit is 1GB. The demo build copies the native module, and a host that cannot load it uses the in-memory engine ([ADR 0028](docs/adr/0028-duckdb-merge-engine.md)).
- The merge MCP tools publish `engine`, `keyCoercion`, union steps, quality, `truncated`, and `engineFallback`. The result is JSON. An error has a stable `code` and a `message`. The reference is [Merge tools for agents](docs/agents/merge-tools.md).
- A version 2 merge spec can stack rows or join three or more sources. Set `version` to 2 and give each source an alias. A spec with `sourceA` and `sourceB` stays valid. Each join step reports quality and uses the fan-out guard. See [ADR 0027](docs/adr/0027-merge-union-and-plans.md).
- A merge preview returns quality facts. The facts are match percent, unmatched rows, duplicate keys, null keys, empty keys, and the fan-out ratio. The Datasets page shows the same facts.
- `guard.maxRatio` sets the fan-out limit. The default is 1.5. A ratio above the limit, or a many-to-many key, blocks the save until the user agrees. The 100000 row cap stays.
- `@dash/merge` joins real Postgres, MySQL, MongoDB, and ClickHouse clusters. The pairs are Postgres with MongoDB, MySQL with Postgres, and MongoDB with ClickHouse. The tests use the database `merge_cross` and drop it at the end. They check inner, left, and full joins, null keys, duplicate keys, decimals, dates, and key text. A strict join maps ClickHouse integer, float, decimal, and date names to a type family.
- Dataset export writes a DynamoDB table and a Databricks table. DynamoDB stores one item for each row. The key is `dash_key`. Databricks sends SQL through the Statement Execution API. Replace deletes rows only after confirmReplace is true. DynamoDB tests use DynamoDB Local. The Databricks live test runs only when the workspace variables are set.
- Dataset export can write Elasticsearch, OpenSearch, and Couchbase. Search export stores one index for each dataset. Couchbase stores one collection. See [Data adapters](docs/data-adapters.md).
- Dataset export can write IBM Db2 and SAP HANA. Each writer quotes the table name and the column names. The adapter reads those names. See [Data adapters](docs/data-adapters.md).
- Dataset export can write ClickHouse and Cassandra. ClickHouse stores a MergeTree table. Cassandra stores a table and uses the first column that does not accept null as the partition key. See [Data adapters](docs/data-adapters.md).
- Dataset export can write Neo4j and Oracle. Neo4j stores one node for each row. The label is the target name. Oracle stores one table with uppercase names. A kind with no writer is not supported. See [Data adapters](docs/data-adapters.md).
- Dataset export writes a Snowflake table. The writer can create, append, or replace that table. It loads rows with INSERT statements through the Snowflake SQL API. Replace deletes rows only after confirmReplace is true.
- The website has a privacy policy at `/privacy-policy/`. The path `/privacy/` opens that page. The footer has a Privacy Policy link. The page describes the data practices in this repository. A missing legal fact is a placeholder.
- Dash Cloud can send a sign-in link and a code. The flag `AUTH_PASSWORDLESS` turns this on. Better Auth checks the link and the code. Resend sends one email. Password sign-in stays. See [ADR 0026](docs/adr/0026-passwordless-sign-in.md).
- Settings can seed a Snowflake source with the Fernway sample. Each domain is a schema named `fernway_<domain>` in the saved database. The table `dash_seed_manifest` is in that schema. The writer loads rows with multi-row INSERT statements. It does not create a warehouse and it does not change the warehouse size. See [ADR 0026](docs/adr/0026-snowflake-demo-seed.md).
- Settings can start fresh on sample company data. Start fresh erases the recorded sample data for the chosen target. Then it seeds that target. The erase drops only objects that `dash_seed_manifest` lists. One source does not erase rows that another source owns. All sources erases every seeded target.
- Settings can seed a MySQL source with the Fernway sample. Each domain is a database named `fernway_<domain>`. The table `dash_seed_manifest` is in that database. The writer does not change `mysql`, `sys`, `information_schema`, or `performance_schema`.
- Sample company data has a Target data source list. All sources keeps the current plan. One source receives every domain. Remove sample data drops only that source. All sources drops every seeded source.
- A Neo4j seed node has the property `_dash_seed`. A second run deletes only those nodes and their relationships. The label stays `<domain>_<table>`. Dash still reads `node.<domain>_<table>`. The writer opens the driver with `createNeo4jDriver`.

### Removed

- This change removes the GitHub Actions workflows `seed-neo4j-demo` and `seed-oracle-demo`. The commands `seed:neo4j-demo` and `seed:oracle-demo` stay. The workflow `neo4j-demo-keepalive` stays.

### Changed

- A data source belongs to one workspace. Each list, read, query, merge, and export uses the current workspace. See [ADR 0031](docs/adr/0031-data-source-workspaces.md).
- An older source with no workspace id belongs to the creator personal workspace. The sample record can also name that source for the sample workspace.
- All sources gives one domain to a seedable source whose kind wins no domain. The domain is the best fit for that kind. A tie follows the domain order. Sources of one kind receive the same domain. The preferred sources keep their domains. The Receives column shows that domain and notes the best fit.
- A MySQL URI `ssl-mode` of `REQUIRED` or `PREFERRED` skips the server certificate check. Before this change, those values turned SSL on and the adapter checked the certificate.
- A Neo4j relationship query adds `startElementId`, `startLabels`, `endElementId`, and `endLabels` to each row. The relationship properties stay in the row.
- The Datasets tab shows each dataset as a row in one list. The newest dataset is at the top. A row shows the name, the two sources with their kinds, the number of rows and columns, the creator, and the date. A row also shows the partial, access, and shared labels. A click or Enter opens the details page. The `dataset` search value opens the same page, so a dataset link stays valid.
- The details page shows the rows in a full-width table. The table fills the height of the window, and the header stays in view. The page shows 100 rows and has first, previous, next, and last page controls. The schema stays hidden until you click **Show schema**. The details card tells who can see the dataset. A person who can manage the dataset clicks **Change access** to open the access form.
- The export destination is a workspace setting. Each member of the workspace uses the same destination. The Settings page shows it. The owner of a personal workspace or an organization admin changes it. The Profile page and the Datasets tab no longer show it. `GET` and `PUT /api/workspaces/:id/export-preference` replace `/api/export-preference` and `/api/users/export-preference`. A destination saved for one user before this change is not used.
- `DATASET_PAGE_SIZE` is now 100. `GET /api/datasets/:id/rows` returns 100 rows when the request has no `limit`.

### Fixed

- A strict join maps ClickHouse integer, float, decimal, and date names to a type family. `Nullable` and `LowCardinality` expose the inner type. `DateTime64` maps to date.
- A strict number key accepts decimal text from the driver. The text `10.50` matches the number `10.5`. The comparison keeps a decimal string, so a large value stays exact.
- `run_merge` sets `truncated` from the output cap of that merge. Before this change, a result of 1000 rows or more was marked truncated.
- A Snowflake select gives each requested column a quoted alias. The result uses the spelling from the query, so a chart can read the Fernway column names.
- The Snowflake connection test keeps the session on the host that issued the token. A redirect to another Snowflake host sends the session token again. Before this change, the next request lost the token and Snowflake rejected the session.
- A locator account sends only the account label in the login request. The host keeps the region. An organization account keeps the full name.
- The dashboard widget test waits 20 seconds. Five seconds was too short while the seed tests run.
- All sources gives every usable source of the chosen kind each domain. A second source that points at the same database is skipped. Removal of that source leaves the data. The Receives column lists the domains.
- The BigQuery test emulator waits 30 seconds for its fixture. The start script prints that container log when a cluster stops. Before this change, the wait was 10 seconds and the log stayed hidden.
- Sample company data starts the run after the Settings request returns. Each insert batch updates the row count. A Postgres lock wait stops after 30 seconds. A Neo4j delete stops when the batch count is missing.
- The MySQL form shows the CA certificate PEM field and the self-signed option when you choose MySQL. The controls stay off until you turn on Use SSL. Before this change, the form hid both options until Use SSL was on. A saved MySQL source shows the same two choices on its card.
- The Data sources page reads the MySQL SSL mode from `@dash/core`. The browser bundle does not include `@dash/adapter-mysql`. Before this change, the page imported that package. The browser then showed `Buffer is not defined`.
- The Add data source form keeps the user field and the password field for a Neo4j URI. The form sends both values with the URI. A URI that already has a user and a password still works. The Oracle form keeps those fields for a connection string. The Couchbase form also keeps the bucket field.
- `run_merge` saves a row that holds null in a column that the source schema marks as required. Some adapters, such as MongoDB, infer the schema from a sample of rows. The merge result now marks a column nullable when a row holds null in it.
- The PostgreSQL adapter reports each failed attempt when a host has more than one address and all attempts fail. Before this change, the error message was empty. The connection test showed no reason, and the MCP tools `get_schema` and `query_data` returned an error with no text.
- The BigQuery client sends a dropped DELETE one more time. The seed writer can then remove a dataset when the emulator closes the socket or stalls the first request.
- Security: the lockfile resolves `cross-spawn` 7.1.2 in place of 7.0.6. `@modelcontextprotocol/client` 2.4.0 accepts `^7.0.5`, so no override is required. Release 7.1.2 fixes CVE-2026-137199, CVE-2026-137197, and CVE-2026-137198. The flaw is command injection on Windows, and Dash runs on Linux. npm published 7.1.2 on 2026-11-29, and the 7-day cooldown applies. This change adds no exclude.
- Security: the lockfile resolves `ws` 8.23.1 in place of 8.21.0. `miniflare` 5.20261019.2-beta requires `ws` 8.21.0, so the override replaces only that version. Release 8.23.1 fixes CVE-2026-140009. `wrangler` pulls this copy through `miniflare`, and the app does not run `ws` in production. npm published 8.23.1 on 2026-11-27, and the 7-day cooldown applies. This change adds no exclude.
- Security: the lockfile resolves `tar` 8.0.2 in place of 7.5.23. `cmake-js` 8.0.0 requires `tar` `^7.5.6`, so the override replaces only 7.5.23. `couchbase` 4.8.0 depends on `cmake-js`, and release 8.0.2 fixes CVE-2026-140240. `tar` runs when the install builds the native addon from source. npm published 8.0.2 on 2026-11-28, so the 7-day cooldown applies and this change adds no exclude.
- An export type name must be one of the known types. `constructor` and `__proto__` do not match.
- A column name cannot be `__proto__`, `constructor`, or `prototype`. A join key reads an own field.
- The site rejects a MongoDB URI that turns off TLS verification.
- Login password checks use async scrypt. A stored hash must use the fixed cost.
- JSON API responses send `Cache-Control: no-store` and `Vary: Cookie`.
- The Cassandra query compiler rejects a `system` or `system_*` keyspace.
- Databricks and BigQuery reject a private or link-local API host. A loopback host stays valid for the local test double.
- Stripe `LIKE` matches `*` as a literal character.
- A login redirect rejects a path that starts with `//` after the URL parser resolves dot segments.
- The production container loads the IBM Db2 CLI driver. The runtime image installs `libxml2`, `libkrb5-3`, and `libgssapi-krb5-2`.
- The website lists DynamoDB with the shipped adapters.
- Dash returns 10,000 DynamoDB rows when one more row exists. Dash marks that page truncated.
- MCP App resources include CSS after Vite emits it. Charts have a fixed content height, and single-widget views show one title.

### Added

- A command seeds the Oracle demo. The size is small. The as-of date is `2026-11-01`. It reads `ORACLE_DEMO_HOST`, `ORACLE_DEMO_SERVICE_NAME`, `ORACLE_DEMO_USER`, `ORACLE_DEMO_PASSWORD`, `ORACLE_DEMO_WALLET_PEM`, and `ORACLE_DEMO_WALLET_PASSWORD`. It does not connect to Postgres or MongoDB. See [ADR 0024](docs/adr/0024-oracle-demo-seed.md).
- `@dash/seed` has an Oracle seed writer. It stores each Fernway table in the connected schema. The table name is `fernway_<domain>_<table>`. The rows match the other writers for the same seed. See [ADR 0024](docs/adr/0024-oracle-demo-seed.md).
- An Oracle data source can use a wallet for mutual TLS. The form accepts `ewallet.pem` and an optional wallet password. Dash stores both values with the other secrets. The adapter passes the PEM text to node-oracledb as `walletContent`. A wallet uses TLS. An omitted port uses 1522.
- A MySQL data source accepts a PEM CA certificate. The form accepts a pasted PEM or a PEM file. Set the self-signed option to skip the server certificate check. That option is less secure and is off by default. A URI `ssl-mode` of `REQUIRED` skips the check. `VERIFY_CA` and `VERIFY_IDENTITY` keep it.
- The Neo4j adapter accepts a read-only Cypher statement on `statement`. `query_data` and a live chart can send it. The adapter checks the text, runs `EXPLAIN`, and uses a read transaction. It returns at most 10000 rows. The transaction stops after 60 seconds. See the Neo4j adapter README.
- A command seeds only the Neo4j demo. The size is small and the as-of date is `2026-11-01`. It reads `NEO4J_DEMO_URI`, `NEO4J_DEMO_USER`, and `NEO4J_DEMO_PASSWORD`. It does not connect to Postgres or MongoDB. The workflow `neo4j-demo-keepalive` runs a daily read. See [ADR 0023](docs/adr/0023-neo4j-demo-seed.md).
- A Neo4j demo seed writer in `@dash/seed`. It stores each Fernway table as nodes with the label `<domain>_<table>`. Relationships join rows that share an id. Neo4j also stores a commerce graph. The other writers do not store that graph. See [ADR 0023](docs/adr/0023-neo4j-demo-seed.md) and [Neo4j seed questions](docs/neo4j-seed-questions.md).
- Dataset visibility. The creator or a workspace manager can share a dataset with the entire organization or with specific people. The Datasets tab has an **Access** section. A dataset from a different workspace shows a **shared with you** label. `PATCH /api/datasets/:id` changes the visibility from a browser session. See [ADR 0022](docs/adr/0022-dataset-visibility.md).
- Dataset export to PostgreSQL, MySQL, MariaDB, BigQuery, Redshift, CockroachDB, MongoDB, or DocumentDB. Other adapters return an explicit reason. The default mode is create. Replace deletes rows only when `confirmReplace` is true. `exportTabularDataset` returns an `ExportReport` for a model tool. A merge result with `schema` and `rows` is valid input. See [ADR 0021](docs/adr/0021-dataset-export.md).
- The Datasets tab imports a merged dataset. `POST /api/datasets/import` stores the rows, the schema, and the provenance. The reply has the dataset id, the name, the row count, the schema, and a link to the Datasets tab. The prompt and the spec are stored when the caller sends them. The tab shows a merged label, one page of rows, and the provenance. A failed import leaves no rows. See [Import a merged dataset](docs/dataset-import.md).
- MCP tools `describe_sources`, `propose_merge`, `run_merge`, and `export_dataset`. `describe_sources` returns `mergeSpecSchema` so the model can write a valid spec. Dash validates the spec, shows a preview, and imports the dataset only after the user confirms. See [ADR 0021](docs/adr/0021-merge-tools.md).
- `@dash/merge` checks a merge spec and joins two adapters. It exports `MERGE_SPEC_JSON_SCHEMA` and `mergeToolError` for the MCP tools. See [ADR 0020](docs/adr/0020-merge-spec-and-engine.md).
- IBM Db2 data source adapter (`@dash/adapter-db2`). Queries use prepared statements and bound parameters. Tests run in process because the community image does not fit CI.
- `@dash/adapter-opensearch` (`packages/opensearch-adapter`) implements `DataAdapter` for Amazon OpenSearch. A structured query reads one index. Filter values are JSON scalars, and field names are validated identifiers. The adapter sends basic auth, or it signs each request with AWS SigV4. `http` is allowed only for a loopback host. The test cluster is the `opensearch` service in `docker-compose.test.yml` at `http://127.0.0.1:9209`.
- `@dash/adapter-mariadb` (`packages/mariadb-adapter`) implements `DataAdapter`. A structured query becomes SQL with `?` placeholders. The driver sends each value with a server prepared statement. `like` uses a binary collation, so the match is case-sensitive. `ilike` becomes `LOWER(column) LIKE LOWER(?)`, because MariaDB has no `ILIKE`. The adapter reads the connection URI in this process. A URI option cannot turn on local file load or debug output. The test cluster is the `mariadb` service in `docker-compose.test.yml`. The URL is `mariadb://dash:dash@127.0.0.1:33039/dash`. An administrator can add the source with a URI. An administrator can also set the host, the port, the database, the user, and the password.
- `@dash/adapter-documentdb` (`packages/documentdb-adapter`) implements `DataAdapter` for Amazon DocumentDB. A structured query compiles to a find command. The adapter validates field names and sends filter values as BSON scalars. The adapter requires TLS and uses the Amazon RDS CA bundle. It sets `retryWrites` to false. It rejects `mongodb+srv`, a TLS verification bypass, and a certificate file path. The local test cluster is the `documentdb` service in `docker-compose.test.yml`. The service is a MongoDB wire-protocol stand-in. Amazon DocumentDB has no local image.
- `@dash/adapter-hana` (`packages/hana-adapter`) implements `DataAdapter` for SAP HANA. Queries use prepared statements and bound parameters. SAP HANA Express is too large for CI. The tests use a fake driver. This adapter has no Docker cluster.
- `@dash/adapter-cockroachdb` (`packages/cockroachdb-adapter`) implements `DataAdapter`. Structured queries compile to parameterized SQL on the PostgreSQL wire protocol. Introspection reads `crdb_sql_type`, skips system schemas, and skips hidden columns. An `INT` value that fits a safe integer becomes a number. A larger `INT` value stays a string. TLS is on by default. A private CA is a PEM string. A serverless cluster name is sent only as `--cluster`. The local cluster is the `cockroachdb` service in `docker-compose.test.yml`. It listens on `127.0.0.1:26229`.
- `@dash/adapter-couchbase` (`packages/couchbase-adapter`) implements `DataAdapter`. Structured queries compile to parameterized SQL++. The adapter validates each name, then quotes it. Values, limits, and offsets stay bound parameters. `ilike` compiles to `LOWER(column) LIKE LOWER($n)` because SQL++ has no `ILIKE`. The local cluster is the `couchbase` service in `docker-compose.test.yml`. Its address is `couchbase://dash:dashdash@127.0.0.1:11299/dash?scope=analytics&network=external`. The password has 8 characters because Community Server requires at least 6.
- `@dash/adapter-neo4j` (`packages/neo4j-adapter`) implements `DataAdapter`. A query reads one node label or one relationship type. Each label, relationship type, property name, and literal is a Cypher parameter. The local test cluster is the `neo4j` service in `docker-compose.test.yml` at `bolt://127.0.0.1:17687`.
- `@dash/adapter-cassandra` (`packages/cassandra-adapter`) implements `DataAdapter`. Queries use prepared CQL and bound values. The adapter quotes each identifier after validation. Introspection reads `system_schema`. CQL has no `OFFSET`, so the adapter reads the page in the client. A filter adds `ALLOW FILTERING`. `neq`, `like`, and `ilike` fail validation. The test cluster is the `cassandra` service on `127.0.0.1:39042`.
- `@dash/adapter-oracle` (`packages/oracle-adapter`) implements `DataAdapter` for Oracle Database. Structured queries compile to parameterized SQL (`:p0` binds). Identifiers are folded to uppercase before quoting. `like` uses `COLLATE BINARY`, and `ilike` compiles to `LOWER(column) LIKE LOWER(:p)`. A `DATE` value is a `YYYY-MM-DD` string. Empty strings are rejected because Oracle stores them as null. Oracle Cloud hosts require TLS and server-name verification, and a cloud host with no port uses 1522. `BLOB` values are returned as bytes, and `BFILE` values are read before the connection closes. The local test cluster is the `oracle` service in `docker-compose.test.yml` (`oracle://dash:Dash_test1@127.0.0.1:15219/FREEPDB1`).
- ClickHouse adapter (`@dash/adapter-clickhouse`). Queries stay in the connected database, including when that database is `default`. The local test cluster is ClickHouse 25.8 on `127.0.0.1:18123`. A closed adapter rejects a later query. ClickHouse cancels the query when the client closes the connection.
- DynamoDB adapter (`@dash/adapter-dynamodb`). Reads use Query when a partition-key equality is present and Scan otherwise. Filter values stay bound. The local test cluster is DynamoDB Local on `127.0.0.1:8009`.
- `@dash/adapter-elasticsearch` implements `DataAdapter` for Elasticsearch. String filters match the field and its `.keyword` subfield. A full page is marked truncated only when another hit exists. Integers past 2^53 are returned as strings. Schema listing loads mappings for the names it returns. Query columns use those mapping types. A read-only user needs the index privileges `read` and `view_index_metadata`, and no cluster privilege. `http` is allowed only for a loopback host. The local test cluster is `http://dash:dash_test@127.0.0.1:9219`.
- `show_dashboard` and `show_widget` display read-only MCP Apps with one shared renderer. Both tools support refresh and direct Dash links. See [MCP Apps](docs/mcp-apps.md).

- API users on the **API tokens** page. An API user is an identity for a script or a service. It can have more than one token, so a service can rotate its token without downtime. To rotate a token, create a new token first. Update the app with the new token. Then revoke the old token. Delete an API user to revoke all of its tokens. See [ADR 0016](docs/adr/0016-api-users-and-token-rotation.md).
- `GET/POST /api/api-users`, `DELETE /api/api-users/:id`, `POST /api/api-users/:id/tokens`, and `DELETE /api/api-users/:id/tokens/:tokenId`. Only a browser session can use them.
- `add_chart_widget` accepts `rows` for a snapshot chart. An agent can save data that it calculated, for example average tickets for each hour. Dash keeps up to 1,000 rows, or 256 KiB of JSON, with the widget. The snapshots on one dashboard can use 2 MiB in total. The rows do not refresh. The chart shows a **Snapshot** label with the save date. Give `rows`, or give `dataSourceId` and `resource`. Do not give both.
- MCP dashboard responses include links. `create_dashboard`, `get_dashboard`, and `list_dashboards` return `dashboardUrl`, and `widgetUrl` for each widget. `add_chart_widget` also returns `widgetId` and `chartUrl`. See [ADR 0015](docs/adr/0015-snapshot-charts-and-links.md).
- A widget link opens a view of the dashboard that shows only that widget. The link can name more than one widget, for example a chart and a table. Each widget card has a **Copy link** button. The view has a **Show all widgets** link.

### Changed

- The merge tools use the dataset import service and the dataset export service.
- `run_merge` stores the prompt and the spec when the caller sends them.
- `export_dataset` writes to the preferred provider. Pass `providerId` to choose another provider.
- The default export mode is create. This tool does not replace rows.
- An unsupported provider returns `export_unsupported`.
- The data-source form can add an Oracle connection. Choosing Oracle sets the port to 1521. Pasting an Oracle Cloud, `tcps://`, or JDBC `@tcps://` URI turns TLS on. Typing a cloud host switches the port to 1522. An explicit TLS flag overrides the URI.
- The Dash app has a new look that follows Soldock: neutral grays, ink for the main action, thin borders, and almost no shadows. The colors are design tokens with light and dark values. See [ADR 0017](docs/adr/0017-design-tokens-and-appearance.md) and the **Design** section of the README.
- The app has a Light, Dark, or System appearance. Select it in the account panel at the bottom of the sidebar. The browser keeps the choice in `localStorage` with the key `dash:appearance`. Before, the app had only a dark look.
- The public website (`@dash/site`) has a new look that agrees with the app. It uses the token names and the token values of the app: neutral grays, ink for the main action, thin borders, and almost no shadows. The gradients, the glow shadows, and the round buttons are gone. See [ADR 0018](docs/adr/0018-website-design-tokens.md).
- The website follows the light or dark mode of the device. It has no appearance setting.
- The website uses the system font stack. It does not load the Outfit and JetBrains Mono fonts.
- The website shows screenshots of the new app. The screenshot on the home page has a dark file for dark mode. The share image (`og.png`) and the icon use the bar chart mark.
- Dash Cloud has three plans: Free ($0, 40 compute hours each month), Pro ($29, 300 hours, then $0.10 for each hour), and Business ($199, always on, with an uptime SLA). The prices are the Cloudflare cost with a 70% gross margin. No plan charges for each user. Before, Cloud had a placeholder price of $0.10 for each compute hour. See [ADR 0019](docs/adr/0019-dash-cloud-plans-and-prices.md).
- The header nav has the links **Home**, **Pricing**, and **GitHub**, at the right before **Sign in**. The **Product** and **Open source** links are gone from the header. The footer keeps them.
- The pricing page shows self-host and Enterprise below the three plan cards. The FAQ tells what a compute hour is and what happens after the included hours.
- Sign-up creates an organization on the plan `free`, not `cloud`. The account page shows an older `cloud` organization as Free.
- On the home page, the MCP tools and the self-host requirements are lists with a description for each item. The adapter tiles have neutral icons, and `adapters.ts` has no `color` field.
- The sidebar has two groups, **Analytics** and **Organization**. The account button at the bottom opens a panel with the Appearance choice, the **Profile** link, and **Sign out**. Before, **Profile** was a row in the sidebar and the button had the name **Log out**.
- At 900px and below, a top bar has a menu button that opens the sidebar as a drawer. Before, the navigation was a row that scrolled sideways.
- Each page starts with the same header: the title, one line of description, and the actions at the right.
- The app uses the system fonts. It does not load fonts from Google Fonts.
- Charts use a new series palette with blue first, and they follow the appearance. A chart fills its widget card.
- A dashboard grid row is 56px in place of 72px, so a dashboard is shorter. The stored layout of a widget does not change. A KPI card shows a small label and the value. The label is not uppercase. On a phone, two KPI cards share a row.
- The **Copy link** button of a widget shows only an icon. Its accessible name stays **Copy link**.
- Each dropdown in the app is a new select. Before, the app used the native select of the browser, which had a different look in each browser. The button has the look of a text field, with a chevron at the right. The list has the look of the workspace menu, with a check mark on the selected option. Some options have a muted second line, for example the access of a workspace member and the data type of a column. The keys follow the WAI-ARIA select-only combobox pattern: the arrow keys, Home, End, Enter, Space, Escape, and type-ahead.
- A table widget aligns number columns to the right with tabular figures. The filter field has a search icon, and a sorted column header has an `aria-sort` value.
- The **Remove** button of a data source is an outline button with red text. The confirmation dialog keeps the red button.
- The favicon is the bar chart mark.
- The product screenshots show the bar chart mark.
- The **API tokens** page is for the REST API only. It does not show the MCP banner or offer the `mcp` scope. Agents stay on the **Agents** page.
- **Breaking:** `POST /api/tokens` issues agent tokens only. A request without the `mcp` scope gets 400. Use `/api/api-users` for an API token.
- An older token without the `mcp` scope becomes an API user when its owner opens the API tokens page. The token keeps its access.
- A token writes its last-use time at most once a minute.
- The **Agent tokens** page is now **Agents** (`/agents`) in the sidebar and in the page header. Connect an agent with OAuth or with a token on that page. The old `/agent-tokens` path opens the Agents page. The API tokens page does not list OAuth agents.
- The **Team** page is now **Members** (`/members`) in the sidebar and in the page header. The old `/team` path opens the Members page. The website and the README also use **Members**.
- Two API error messages use "member" in place of "team". `POST /api/invitations` returns "That email already belongs to a member". An API token request to invite a person or to change a role returns "Session authentication required to manage members".
- The `demo.dash.io` Worker sends `X-Forwarded-Proto` and `X-Forwarded-Host` to the container. It replaces values that the client sent.
- `DEMO_ENVIRONMENT` replaces `DASH_SEED_DEMO` and `DASH_SEED_DEV_SOURCES`. Set it to `true` to show **Sample company data**. `demo.dash.io` sets this value. The flag works in production.
- A seed run skips a data source when its database is not available. The run writes the other sources.

### Removed

- **Breaking:** the built-in `demo` adapter and the `demo` data source kind. Dash does not seed a sample warehouse or a Growth overview dashboard. On the first request, Dash deletes stored `demo` data sources and the widgets that read them. It also deletes a dashboard that has no widget left.
- **Breaking:** Dash does not create the `admin@dash.dev` account. Create the first account at `/register`. The login page does not show a demo password.

### Fixed

- The sidebar stays the full height of the window when you scroll a long dashboard. Before, the hidden status text of each widget card made the page taller than the window. The page then scrolled, and the sidebar stopped above the bottom of the window.
- **Security:** an API token cannot change the profile, the password, or the organization settings. `PATCH /api/users/me` and `PATCH /api/settings` need a browser session. Before, a leaked `write` token could set a new password and take over the account.
- A signed-out user who opens a Dash link returns to that link after sign-in. Before, Dash opened the dashboard list.
- `add_chart_widget` reports "Dashboard not found" when the dashboard is deleted during the call. Before, the tool sent an empty result.
- The dashboard page can save a dashboard after `add_chart_widget` adds a chart to it. Before, MongoDB stored each unset chart field as null, and the save failed with 400. The tool does not store unset fields now, and the save accepts the null fields of earlier charts.
- A domain that finished before its database dropped does not hide a failed domain on another source.
- Startup deletes `admin@dash.dev` when the password is still `dashadmin`. It also deletes that account's sessions and tokens. An account with a different password stays.
- A timeout or a connection reset on a live data source fails that seed step. Only a refused connection, a missing name, or a missing database is skipped.
- A missing BigQuery project is skipped. The seed run writes the other sources. A missing dataset is still created.
- Startup gives the admin role to the oldest active member before it deletes `admin@dash.dev`, when that account is the only admin. A pending account is not promoted.
- Startup clears the first-admin record before it deletes that account. A stopped cleanup still lets the next account become admin. A live administrator keeps the record.

- A table widget fills its dashboard card and scrolls inside it. The header row stays in view during the scroll. Before, a long table ran past the bottom of its card and over the widgets below it.
- The seeded "First response by priority" chart uses the short series names `median_minutes` and `sla_minutes`, so its legend fits in the card. The `mart_first_response_by_priority` columns have the same new names.
- A concurrent first registration does not keep an account when its email domain is not on the list. Only the account that claims the first user skips the list.
- A rejected registration cannot sign in when removal of that account fails. The account stays pending, and a later attempt removes it or accepts it.
- A later registration does not remove the pending account that claimed the first admin. That account becomes the administrator.
- A pending account that has started the first-admin claim is not removed before that claim is stored.
- [dev.dash.io](https://dev.dash.io) does not fail each request with `Error proxying request to container` after the container gets SIGTERM. The Node server stopped its listener but stayed alive, because the MongoDB client and the cached data-source adapters kept their sockets open. Cloudflare then saw a running container and did not start a new one. A Nitro `close` hook now closes those clients, so the process exits. After the hook starts, a request that is still running cannot open a new database client or adapter. If a handle keeps the process alive for 10 seconds, the server exits with code 1. CI runs `pnpm test:shutdown` on the built server.
- Cloud setup installs Aikido Safe Chain 1.5.27. Version 1.5.15 exits on pnpm 12, so the environment build fails and agents boot the default image.
- Sidebar sections use a subtle blue selected state with a left accent and brighter icon. Keyboard focus gets its own inset outline, and the current section is announced to screen readers.
- App MongoDB connections authenticate a URI user against `admin` when `authSource` is omitted, which is where Atlas stores SCRAM users. The database named in the URI is created on that first connection. A `dbAdmin` role still cannot store accounts; sign-in reports that the user needs `readWrite` on that database. MongoDB data-source connection strings follow the same `authSource` default.
- `pnpm dev` reads `MONGODB_URI`, `DASH_SECRET`, and `DEMO_ENVIRONMENT` from the repo `.env`. Vite does not copy those unprefixed variables into the server process. Values already set in the environment win, and production ignores `.env`.
- Databricks SQL sends integers outside the 32-bit range as `BIGINT`, keeps `DECIMAL` values and integers that do not fit a safe JavaScript number as strings, and inlines `LIMIT` and `OFFSET`. Query pages request one extra row so an exact page is not marked truncated. External result links are refused even when some rows arrived inline, repeated chunks are rejected, and closing the client or timing out cancels the warehouse statement. `http` is allowed only for loopback. Introspection normalizes DuckDB and Spark type names, skips unnamed columns, and stops after 10,000 columns unless a schema is set. The test cluster receives `DASH_TEST_DATABRICKS_TOKEN`, `DASH_TEST_DATABRICKS_WAREHOUSE`, `DASH_TEST_DATABRICKS_CATALOG`, and `DASH_TEST_DATABRICKS_SCHEMA`.

### Added

- OAuth for MCP clients. Give an agent, for example a ChatGPT connector, the MCP URL and select OAuth. The agent opens Dash in the browser. The signed-in user sets the name, workspace, and access, then selects **Create agent**. Dash creates the agent at that time. Before, ChatGPT showed "Couldn't discover OAuth settings" because Dash served no OAuth metadata. New endpoints: `/.well-known/oauth-protected-resource` (RFC 9728), `/.well-known/oauth-authorization-server` (RFC 8414), `POST /oauth/register` (RFC 7591), the `/oauth/authorize` consent page, and `POST /oauth/token`. Dash accepts only the authorization code grant with PKCE S256. Access tokens expire after one hour and work only at `/mcp`. Each refresh token works once, and an agent stops after 90 days without a refresh. A wrong verifier does not use up a code. A second use of a code with its verifier revokes its agent. `/mcp` answers 401 with a `WWW-Authenticate` challenge. New optional variable: `DASH_PUBLIC_URL`. See [ADR 0014](docs/adr/0014-mcp-oauth.md).
- Deploy of the public website (`@dash/site`) to [dev.dash.io](https://dev.dash.io). A second Cloudflare Worker, `dash-site-development`, sends each request to one container. The container runs the standalone Next.js server from the new `Dockerfile.site`. The config is `wrangler.site.jsonc`. The workflow `deploy-dev` and the script `pnpm deploy:dev` now deploy the website. `DASH_CLOUD_MONGODB_URI` is a Worker secret (`wrangler secret put DASH_CLOUD_MONGODB_URI --config wrangler.site.jsonc`). The marketing pages work without it. The Worker adds `X-Robots-Tag: noindex, nofollow` to each response. See [ADR 0013](docs/adr/0013-demo-host-and-dev-website.md).

- Dash Cloud accounts in `@dash/site`. `/register/` creates an account and an organization on the Cloud plan. `/login/` signs in, and `/account/` shows the account and its organization. Accounts, organizations, and sessions live in the MongoDB database that `DASH_CLOUD_MONGODB_URI` names. Passwords use scrypt, and a session lasts 30 days in an `HttpOnly` cookie. After 10 failed sign-ins for one email, sign-in for that email stops for 15 minutes. The website now runs as a Node.js server (`pnpm --filter @dash/site start`), not as a static export. The marketing pages stay static. New dependencies of `@dash/site`: `mongodb` 7.7.0 and `zod` 4.6.7, the versions that `@dash/web` uses. See [ADR 0012](docs/adr/0012-dash-cloud-accounts.md).
- Public website in the new `@dash/site` package (`packages/site`). The website tells visitors that Dash is open source under the MIT license and free to host. It also describes Dash Cloud, the paid hosted service. Pages: home, pricing, and open source. Dash Cloud bills by compute hour, with no charge for each user. The rate on the site is a placeholder. Dash Cloud runs in the website: sign-up is at `/register/` and sign-in is at `/login/`. The stack is Next.js 16, Tailwind CSS 4, Biome 2, and Vitest. `pnpm dev:site` starts it on port 3001, and `pnpm lint` runs Biome. CI runs `pnpm lint` and builds the website. See [ADR 0011](docs/adr/0011-public-website.md).
- Demo seed for data sources. When `DEMO_ENVIRONMENT` is `true`, **Settings** shows **Sample company data**. An administrator can write the Fernway sample company into the configured Postgres, MongoDB, and BigQuery sources. The run adds six dashboards in a shared **Fernway** workspace. The numbers agree across sources: finance MRR equals the subscriptions, and collections equal the charges. Dash refuses a schema, dataset, or collection that it did not create. New endpoint: `GET/POST/DELETE /api/dev-seed`, for an admin session only. The generator is the new `@dash/seed` package, with `@faker-js/faker` 10.6.0. See [ADR 0010](docs/adr/0010-dev-seed-data-sources.md).
- `@dash/adapter-bigquery` exports `BigQueryAdminClient` for dataset and table management, streaming inserts, and load jobs by multipart upload. Only the seed writer uses it. `@dash/adapter-postgres` exports `postgresPoolConfig`.
- The Postgres test cluster creates an empty `fernway` database for development seeding.
- Administrators can save the email domains that can create accounts. An empty list allows every domain. Open registration and invitations both use the list. The first account does not use the list.
- The Agent tokens page creates and revokes tokens for MCP access. The banner shows the full MCP URL from the current site address, with a copy button.
- Each Dash instance serves one organization with multiple workspaces. Each user receives a personal workspace that they can share with existing organization members.
- Organization admins can create shared workspaces and manage viewer or editor access. Dashboard API and MCP requests check workspace access.
- The sidebar has a workspace selector. Workspace links retain the selected workspace. New API tokens bind to that workspace.


- Cloudflare logging for [dev.dash.io](https://dev.dash.io). `wrangler.jsonc` turns on Workers Logs, with invocation logs, for the `dash-development` Worker and turns on logs for its container, so the Node server's stdout and stderr reach the Cloudflare dashboard. The Worker logs `request blocked` with the reason when `DASH_SECRET` or `MONGODB_URI` is missing, `container started` when the instance boots, and `container stopped` or `container crashed` with the exit code.
- Team page (`/team`) listing every member with their role. Roles are **Admin** and **User** (stored as `member`). Administrators can change a member's role; the last admin cannot be demoted. Administrators can invite people by email and role. Dash creates a single-use sign-up link to share, valid for 7 days, that works while open registration is off. Inviting the same email again replaces the open link. Pending invitations can be reissued or revoked. Invitation tokens are stored as SHA-256 and travel in the URL fragment. New endpoints: `GET /api/members`, `PATCH /api/members/:id`, `GET/POST /api/invitations`, `DELETE /api/invitations/:id`, and the public `POST /api/auth/invitation` and `POST /api/auth/invitation/accept`. Inviting and role changes require an admin session; API tokens cannot use them. See [ADR 0008](docs/adr/0008-team-invitations.md).
- Public `GET /healthz` and `GET /ping` endpoints. Both run a MongoDB `ping` against the app database and return 503 when it is unreachable. A failed probe drops the cached client so the next check can reconnect.
- Dev deploy to [dev.dash.io](https://dev.dash.io). A Cloudflare Worker proxies every request to one container running the `@dash/web` Node server. `wrangler` is a root dev dependency. GitHub Actions workflow `deploy-dev` runs `wrangler deploy` on pushes to `main`. The deploy does not require `DASH_SECRET`; that Worker secret is added after the Worker exists. The demo user is not seeded. Container disk resets when the instance sleeps or a new image rolls out.
- `@dash/adapter-stripe` (`packages/stripe-adapter`) implementing `DataAdapter`. Structured queries read Stripe customers, charges, invoices, and subscriptions. Filters Stripe Search can express are sent as a search query. Sorts other than newest-first read every matching row before paging, and a query that is still incomplete after 10,000 rows fails. The connection test accepts a restricted key that can list any supported object. Summaries record live versus test for restricted keys. The secret key is omitted from connection summaries. `http` is allowed only for a loopback host, and redirects are not followed. The local test cluster is the `stripe` service in `docker-compose.test.yml` at `http://127.0.0.1:12119`.

- `@dash/adapter-redshift` (`packages/redshift-adapter`) implementing `DataAdapter`. Structured queries compile to parameterized SQL over the PostgreSQL wire protocol. Connections encrypt by default. `sslmode=require` and `verify-ca` check the certificate chain without the host name, and `verify-full` checks both. Queries stop after 60 seconds. Null filters compile to `IS NULL` / `IS NOT NULL`. The local test cluster is the `redshift` service in `docker-compose.test.yml`, a PostgreSQL stand-in on `127.0.0.1:54399`.
- `@dash/adapter-databricks` (`packages/databricks-adapter`) implementing `DataAdapter`. Structured queries compile to parameterized Databricks SQL (`:p0` binds) over the Statement Execution API. The local test cluster is the `databricks` service in `docker-compose.test.yml`, a 512 MiB in-memory DuckDB warehouse behind that API.
- `@dash/adapter-mysql` (`packages/mysql-adapter`) implementing `DataAdapter`. Structured queries compile to parameterized SQL (`?` placeholders). `like` uses a binary collation so it stays case-sensitive; `ilike` compiles to `LOWER(column) LIKE LOWER(?)` because MySQL has no `ILIKE`. Connection URIs are parsed in-process so driver query parameters cannot enable `LOCAL_FILES` or `debug`. The local test cluster is the `mysql` service in `docker-compose.test.yml` (`mysql://dash:dash@127.0.0.1:33029/dash`). Administrators can add it from a `mysql://` URI or from host, port, database, user, and password fields.
- `@dash/adapter-bigquery` (`packages/bigquery-adapter`) implementing `DataAdapter`. Structured queries compile to parameterized GoogleSQL. The local test cluster is the `bigquery` service in `docker-compose.test.yml`, a 256 MiB in-memory emulator.
- `@dash/adapter-mongodb` (`packages/mongodb-adapter`) implementing `DataAdapter`. Structured queries compile to a MongoDB `find` with validated field names and scalar BSON values. The local test cluster is the `mongodb` service in `docker-compose.test.yml`.
- Local Docker Compose clusters for adapter tests, started with `pnpm test:services:start` and stopped with `pnpm test:services:stop`. Postgres, MySQL, MongoDB, BigQuery, Databricks SQL, Redshift, and Stripe adapter tests run against those clusters.
- `@dash/adapter-snowflake` (`packages/snowflake-adapter`) implementing `DataAdapter` with parameterized SQL (`?` binds) over the Snowflake HTTPS session API.
- README screenshots of sign-in, dashboards, the sample warehouse, a custom regional revenue page, the same chart inside Claude Code, API tokens, settings, and profile.
- PNPM workspace monorepo on Node.js 24 (Active LTS).
- `@dash/core` package with data-adapter types, structured queries, chart specs, dashboards, and API token helpers.
- `@dash/adapter-postgres` implementing `DataAdapter` with parameterized SQL.
- `@dash/web` MVP (in `packages/web`): login, register, profile, settings, admin data sources, dynamic dashboards, TanStack Charts, TanStack Table, REST API with session and hashed API tokens, and an MCP server at `/mcp`.

### Changed

- Security: `@dash/web`, `@dash/site`, `@dash/seed`, and `@dash/adapter-mongodb` pin `mongodb` 7.8.0. The previous pin is 7.7.0. Release 7.8.0 fixes CVE-2026-126837. A forged DNS SRV answer can send a `mongodb+srv://` client to another host.
- npm published 7.8.0 on 2026-10-30. That date is outside the 7-day cooldown. The workspace file keeps the current cooldown list. Rebuild the app image and the website image. Redeploy both services.

- Security: the lockfile resolves `seroval-plugins` 1.7.7 in place of 1.6.11. The lockfile resolves `seroval` 1.7.7 in place of 1.6.11. `seroval-plugins` 1.7.7 fixes AIKIDO-2026-363572 and GHSA-fc89-m4rj-8472. No parent release requires 1.7.5, so overrides replace the older copies. npm published 1.7.7 on 2026-11-02. The 7-day cooldown applies, and this change adds no exclude.

- **Breaking:** the app deploy moved from `dev.dash.io` to [demo.dash.io](https://demo.dash.io). The `dash-development` Worker keeps its name, its container, and its secrets. The app workflow is now `deploy-demo`, and the app script is now `pnpm deploy:demo`. `dev.dash.io` shows the website. Each app user signs in again on the new host. A manual run of a deploy workflow now deploys only from `main`.

- Security: `@dash/site` depends on `next` 16.4.5. The previous pin was 16.4.3. This release fixes AIKIDO-2026-922418. It also fixes GHSA-mfr8-8qww-v76h, GHSA-vc7v-qv4w-wrv8, GHSA-rhh4-g77r-r9qj, GHSA-vvgp-ww4w-46vf, GHSA-pc58-hwjq-p385, GHSA-f3mh-rxg3-f5g2, and GHSA-7qx7-33qx-rqx2. npm published 16.4.5 on 2026-11-03. The 7-day cooldown applies. This change adds no exclude.
- Security: the lockfile resolves `vite` 8.3.7 in place of 8.3.5. This release fixes GHSA-p4f5-76q4-ffq7. Vite 8.3.5 lets a network dev server read a file or run code. Vite 8.3.7 closes that path. The workspace file excludes 17 versions from the 7-day cooldown. Jared must approve that list.

- The README screenshots show the Fernway sample company. The Executive overview and Customer support dashboards replace Growth overview and Regional revenue review.

- The button to copy the MCP URL uses an icon and an accessible label.

- The workspace menu uses icons and a selected marker. It appears only when the user has more than one workspace.

- Security: the lockfile resolves `undici` 7.30.1 in place of 7.29.1. `miniflare` from `wrangler` 4.152.0 requires `undici` 7.29.1. `pnpm-workspace.yaml` overrides only that version. The release fixes CVE-2026-109829, CVE-2026-87018, CVE-2026-109869, and CVE-2026-109383. npm published 7.30.1 on 2026-10-15, so the 7-day cooldown applies. `trustPolicy: no-downgrade` accepts 7.30.1, and this change adds no exclude.
- Data sources, team members, invitations, and settings belong to the organization. This change does not migrate existing dashboards or tokens.

- The login page shows `admin@dash.dev` only when `DASH_SEED_DEMO` is enabled. With seeding off, the first account is created at `/register` and becomes the administrator.
- App state (users, sessions, API tokens, settings, data sources, and dashboards) is stored in MongoDB. `MONGODB_URI` is required and must name a database. `dev.dash.io` reads it from a Worker secret (`wrangler secret put MONGODB_URI`); requests return 500 until `DASH_SECRET` and `MONGODB_URI` are both set. `DASH_DATABASE_PATH` is gone.
- The data-source form can add an Amazon Redshift connection. Choosing Redshift starts with encryption on and clears a URI left over from another kind. Pasting a Redshift URI updates the SSL checkbox from `ssl` and `sslmode`. An explicit SSL flag overrides the URI. Explicit host, port, database, user, and password fields override the same parts of a URI.
- MySQL executes queries with server-side prepared statements, keeping filter values and pagination parameters separate from SQL text.
- MySQL validates identifiers again at the SQL construction boundary and emits only fixed `ASC`/`DESC` sort keywords. Invalid names are rejected rather than cleaned; bound filter values retain their original text.
- Security: `seroval` and `seroval-plugins` 1.6.7 → 1.6.11 (CVE-2026-116581, CVE-2026-116584, CVE-2026-116582, CVE-2026-116583). `@tanstack/router-core` and the Start packages still depend on `^1.6.7`, so `pnpm-workspace.yaml` overrides only versions below 1.6.11. No cooldown skip.
- The data-source form no longer offers Sample warehouse. Postgres, MySQL, Snowflake, MongoDB, BigQuery, Databricks SQL, and Redshift are the kinds an administrator can add.
- Adding a data source starts with a connection URI. Postgres, MySQL, Redshift, Databricks SQL, Snowflake, and MongoDB take their native URIs. BigQuery takes `bigquery://project/dataset`, with optional `location` and `endpoint` query parameters. Field entry is still available, and a BigQuery service account key is pasted separately.
- MongoDB queries keep a dotted collection name when that collection exists, and otherwise still accept `database.collection` for the connected database. Connection strings may be replica-set seed lists and cannot turn off TLS verification. The saved summary reports effective TLS, including the `mongodb+srv` default. `neq null` matches values that are present and not null. Integers that do not fit a safe JavaScript number, and non-integer `Decimal128` values, stay strings.

- Postgres adapter connections fail after 10 seconds instead of waiting on the operating system timeout.
- `@dash/web` moved from `core/` to `packages/web`. `@dash/adapter-postgres` moved from `data-adapters/postgres` to `packages/postgres-adapter`. The root `pnpm-workspace.yaml` lists `packages/*`. A database left at `core/data/dash.sqlite` is moved to the web package data directory on startup when the default `DASH_DATABASE_PATH` is still in use.
- Security: `@tanstack/react-start` 1.168.56 → 1.168.61 (with aligned `@tanstack/react-router` 1.170.42 and `@tanstack/start-server-core` 1.169.40), `zod` 4.6.5 → 4.6.6, and `source-map-js` 1.2.1 → 1.2.2.
- Chart widgets render with TanStack Charts (`@tanstack/charts@1.0.0`) instead of Apache ECharts. Stored `ChartSpec` documents are unchanged. That release is exempt from the 7-day dependency cooldown; the exception is version-scoped in `pnpm-workspace.yaml`.
- `/` no longer shows a marketing landing page. Signed-in visitors go to dashboards; everyone else goes to sign-in.
- README requirement is pnpm 12, matching the `package.json` pin (`12.5.1`).
- Data sources admin page can add Postgres, MySQL, Snowflake, MongoDB, BigQuery, Databricks SQL, or Redshift, and can remove any source, including a seeded sample warehouse.
