# Dash

AI-first analytics: dashboards, charts, and data sources you can drive from the UI or from [MCP](https://modelcontextprotocol.io).

Dash is a modern Tableau / Looker-style workspace. Agents can list warehouses, run structured queries, and add chart widgets to dashboard pages through the built-in MCP server.

## Screenshots

The screenshots show the Fernway sample company in Postgres, BigQuery, and MongoDB. To get the same dashboards, see [Sample company data](#sample-company-data-development). The Claude Code screenshot comes from an earlier build with a built-in sample warehouse.

### Sign in

`/` opens this page until you are signed in. A signed-in visit goes straight to dashboards.

<img alt="Login form prefilled with the local demo account" src="docs/screenshots/login.png" width="880">

### Dashboards

<img alt="Dashboards list in the Fernway workspace with six dashboards" src="docs/screenshots/dashboards.png" width="880">

### Executive overview

ARR, net revenue retention, paying customers, and gross margin. Charts show ARR by segment, new logos by region, MRR movements, and the burn multiple. A table lists the top 25 customers. The data comes from the finance warehouse in BigQuery, and from the product database and the billing export in Postgres.

<img alt="Executive overview dashboard with KPI cards, ARR and MRR charts, and a top customers table" src="docs/screenshots/executive-overview.png" width="880">

### Dark appearance

Select **Dark** in the account panel at the bottom of the sidebar. **System** follows the device.

<img alt="Executive overview dashboard in the dark appearance" src="docs/screenshots/executive-overview-dark.png" width="880">

### Customer support

Open tickets, first response time, CSAT, and NPS. Charts show ticket volume, categories, response time by priority, and survey results. The data comes from the support collections in MongoDB.

<img alt="Customer support dashboard with KPI cards, ticket charts, and a table of open tickets" src="docs/screenshots/customer-support.png" width="880">

### In Claude Code

The same product-revenue chart, drawn in the session after a Dash MCP query against the sample warehouse.

<img alt="Revenue by product bar chart inside Claude Code" src="docs/screenshots/claude-code.png" width="880">

### Data sources

<img alt="Data sources page with the Fernway Postgres, BigQuery, and MongoDB sources" src="docs/screenshots/data-sources.png" width="880">

### API tokens

An API user is an identity for a script or a service that calls the REST API. Each API user can have more than one token, so you can rotate a token without downtime. Revoke a token to stop only that token. Delete the API user to revoke all of its tokens.

<img alt="API tokens page with two API users, one with two active tokens during rotation" src="docs/screenshots/api-tokens.png" width="880">

### Members

Everyone in the organization with their role. Administrators invite people with a single-use link and switch members between **User** and **Admin**.

<img alt="Members page with members, roles, an invite form, and a pending invitation" src="docs/screenshots/members.png" width="880">

### Settings

<img alt="Organization settings, the Sample company data panel after a seed run, and the Dash MCP endpoint" src="docs/screenshots/settings.png" width="880">

### Profile

Open the account panel at the bottom of the sidebar and select **Profile**.

<img alt="Profile page for the demo admin user" src="docs/screenshots/profile.png" width="880">

## Requirements

- [Node.js 24](https://nodejs.org/) (Active LTS)
- [pnpm](https://pnpm.io/) 12 (pinned to 12.16.1 in `package.json`)
- MongoDB. App state is the database named in `MONGODB_URI`.

## Monorepo

```text
packages/web/                @dash/web              UX + REST API + MCP (TanStack Start)
packages/site/               @dash/site             Public website (Next.js, static export)
packages/core/               @dash/core             Shared types and adapter interfaces
packages/seed/               @dash/seed             Development seed: Fernway sample company and writers
packages/postgres-adapter/   @dash/adapter-postgres
packages/mysql-adapter/      @dash/adapter-mysql
packages/mariadb-adapter/    @dash/adapter-mariadb
packages/hana-adapter/       @dash/adapter-hana
packages/snowflake-adapter/  @dash/adapter-snowflake
packages/mongodb-adapter/    @dash/adapter-mongodb
packages/bigquery-adapter/   @dash/adapter-bigquery
packages/databricks-adapter/ @dash/adapter-databricks
packages/redshift-adapter/   @dash/adapter-redshift
packages/stripe-adapter/     @dash/adapter-stripe
packages/db2-adapter/        @dash/adapter-db2
packages/opensearch-adapter/ @dash/adapter-opensearch
packages/documentdb-adapter/ @dash/adapter-documentdb
packages/cockroachdb-adapter/ @dash/adapter-cockroachdb
packages/couchbase-adapter/   @dash/adapter-couchbase
packages/neo4j-adapter/      @dash/adapter-neo4j
packages/cassandra-adapter/  @dash/adapter-cassandra
packages/oracle-adapter/     @dash/adapter-oracle
packages/clickhouse-adapter/ @dash/adapter-clickhouse
packages/dynamodb-adapter/   @dash/adapter-dynamodb
packages/elasticsearch-adapter/ @dash/adapter-elasticsearch
```

Workspaces are declared in the root `pnpm-workspace.yaml`.

## Quick start

```bash
pnpm install
cp .env.example .env
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000). The app starts with no organization. Create one, and invite its first administrator:

```bash
pnpm org create --name Acme --email you@example.com
```

With no email settings, the terminal shows the invitation email. Open its link to set a password.

You can also use the operator area. The first start prints a link for the first operator. See [Operators](#operators).

To use one organization with no command, set `DASH_MULTI_TENANCY=false`. Sign-in then points at `/register`, and the first account becomes the administrator. See [Organizations](#organizations).

Set `MONGODB_URI` in `.env` or the environment before starting the app. `pnpm dev` reads the repo `.env`; a variable already set in the environment wins. The path is the database name (`/dash`). Dash creates that database the first time it connects. A username without `authSource` authenticates against `admin`, where Atlas stores SCRAM users, and that user needs the `readWrite` role on the database. Change `DASH_SECRET` before exposing the app.

## Public website

`packages/site` (`@dash/site`) is the public website. It tells visitors that Dash is open source and free to host, and it describes the paid Dash Cloud service. The stack is Next.js, Tailwind CSS, Biome, and Vitest.

```bash
pnpm dev:site
```

Open [http://localhost:3001](http://localhost:3001). The marketing pages need no database. Dash Cloud accounts need MongoDB:

1. Start the clusters with `pnpm test:services:start`, or use a different MongoDB server.
2. Copy `packages/site/.env.example` to `packages/site/.env.local`.
3. Set `DASH_CLOUD_MONGODB_URI`. The path is the database name, for example `mongodb://dash:dash@127.0.0.1:27029/dash_cloud?authSource=admin`.

`pnpm --filter @dash/site build` makes a Node.js server, and `pnpm --filter @dash/site start` runs it on port 3001.

- The website uses the design tokens of the app and follows the light or dark mode of the device. The tokens are in `packages/site/src/app/globals.css`. See [Design](#design) and [ADR 0018](docs/adr/0018-website-design-tokens.md).
- Repository, Dash Cloud, and contact links are in `packages/site/src/lib/site.ts`.
- Plan names, prices, and features are in `packages/site/src/content/plans.ts`. Change a price there, not in a component. [ADR 0019](docs/adr/0019-dash-cloud-plans-and-prices.md) gives the cost of a compute hour and the margin rule.
- Dash Cloud runs in this website, not on a separate host. Public account creation is closed. A visitor joins the waitlist at `/waitlist/`. Sign-in is at `/login/`, and `/account/` shows the account. Search engines do not index these pages.
- Passwords use scrypt. A session lasts 30 days in an `HttpOnly` cookie. After 10 failed sign-ins for one email, sign-in for that email stops for 15 minutes.
- A sign-in link and a code stay off until `AUTH_PASSWORDLESS` is `true`. Set `RESEND_API_KEY`, `EMAIL_FROM`, and `BETTER_AUTH_SECRET` in `.env.local`. See [ADR 0026](docs/adr/0026-passwordless-sign-in.md).
- Billing and the hosted Dash workspace are not built yet.
- The prices and the `hello@dash.io` address are placeholders until launch.

See [ADR 0011](docs/adr/0011-public-website.md) and [ADR 0012](docs/adr/0012-dash-cloud-accounts.md).

## Organizations

One Dash server can hold many organizations. Each organization has its own databases, encryption key, and connection pools. See [ADR 0048](docs/adr/0048-multi-tenancy.md).

`DASH_MULTI_TENANCY` selects the mode:

| Value | Development | Production |
| --- | --- | --- |
| Empty | Many organizations | One organization |
| `false` | One organization | One organization |
| `true` | Many organizations | Only with `DEMO_ENVIRONMENT=true`. In other cases, Dash does not start |

In production, multi-tenant mode has more requirements:

- `DASH_PUBLIC_URL` must be the `https` address of the server. Dash refuses requests for a different host.
- `RESEND_API_KEY` and `EMAIL_FROM` must be set. See [Email](#email).
- `DASH_TRUST_PROXY` must be `true` or `false`. Set `true` only when a proxy sends all requests, overwrites `X-Forwarded-Host`, and adds the client address to `X-Forwarded-For`.
- `DASH_CLOUD_MANAGED`, `DASH_CLOUD_GATEWAY`, and `NODE_USE_ENV_PROXY` must be off.
- `DASH_EMAIL_VERIFICATION` must not be `false`.
- `PGPASSWORD` and `PGPASSFILE` must be empty.
- The database name in `MONGODB_URI` must have 44 bytes or less. On an Atlas Free or Flex cluster, the limit is 19 bytes.
- The MongoDB user needs `readWrite` on each database that starts with that name.

A person has one account and can be a member of many organizations. The page address contains `organization=<id>`. Open the account menu to change to a different organization. An API client or an agent uses one token for each organization.

An administrator adds people from **Members**. Dash sends the invitation by email, and the administrator does not see the link. A person with an account signs in and then opens the link. An administrator can also remove a member. The tokens and agents of that member stop, and the administrators receive the personal workspace.

Some functions change in this mode:

- Registration is closed. Each person needs an invitation.
- Each person confirms the email address before the first sign-in.
- An administrator cannot change the organization name.
- SAP HANA, Couchbase, and Db2 sources are off. Their drivers open connections that Dash cannot check.
- In production, a source cannot use a private or local address. An operator can open a private network for one organization.
- A source needs its own credentials. BigQuery needs a service account key, and OpenSearch with a region needs AWS keys.
- A MongoDB source uses a user name and a password. A connection string cannot name a file on the server.

Each organization has these limits. An operator can change them.

| Limit | Default |
| --- | --- |
| Queries at the same time | 16 |
| Refresh jobs in the queue | 500 |
| Data sources | 100 |
| Dataset rows | 5,000,000 |

### Operators

An operator creates organizations at `/operator`. An operator account is separate from all other accounts, and it cannot read the data of an organization.

`pnpm org operator` prints a one-time link for a new operator. `DASH_SECRET` signs the link, so the server needs no other setting. Run the command with the `DASH_SECRET` and the `DASH_PUBLIC_URL` of the server:

```bash
read -rs DASH_SECRET && export DASH_SECRET
```

```bash
DASH_PUBLIC_URL=https://dash.example.com pnpm org operator
```

The link works for 24 hours. Use `--hours` for a different time, up to 168 hours. A person with `DASH_SECRET` can make an operator, so keep it safe. A development server prints a link at the first start.

A session lasts 30 minutes. Each change needs the password again, and Dash records it. In production, put an access rule of your network in front of `/operator*`. That path contains the pages and the API.

An operator can:

- Create an organization and invite its first administrator.
- Suspend an organization and start it again.
- Delete an organization. Dash removes its data after 30 days. Before that time, an operator can stop the deletion.
- Change the limits and the private networks of an organization.
- Stop an account.

### The move of an existing install

An existing install moves by itself at the first start in multi-tenant mode. Its organization keeps its database, passwords, tokens, and sources. Each person signs in again and confirms the email address.

Before the move, do these steps:

1. Make a backup of the database.
2. Run `pnpm org check` with `DASH_MULTI_TENANCY=false`. It lists the data sources that stop after the move. It opens no source.
3. Set the variables from the list above.

To return to one organization, do these steps:

1. Stop the server.
2. Run `pnpm org single`. The other organizations stay in their databases, and nobody can open them.
3. Set `DASH_MULTI_TENANCY=false`.
4. Start the server.

### Email

Dash uses [Resend](https://resend.com) to send email. Set `RESEND_API_KEY`, `EMAIL_FROM`, and `DASH_PUBLIC_URL`. With no key, a development server prints each email in the terminal.

Multi-tenant mode always uses email for invitations, address confirmation, and password reset. An install with one organization does the same with `DASH_EMAIL_VERIFICATION=true`. Without that variable, it sends no email.

### Scheduler

`DASH_SCHEDULER` selects what starts the scheduled refresh work:

| Value | Function |
| --- | --- |
| `internal` | The timers of the server. This is the default |
| `external` | A request from a scheduler of your choice |
| `off` | Nothing. Use this value for a server that only answers requests |

For `external`, set `DASH_SCHEDULER_SECRET` to 32 characters or more. The scheduler then sends this request, for example each minute:

```bash
curl -X POST -H "Authorization: Bearer $DASH_SCHEDULER_SECRET" https://dash.example.com/api/system/tick
```

The reply contains only numbers and times. `remaining` is `true` when more work waits. `nextDueAt` is the time of the next work. A reply comes after 25 seconds at most, and a longer job then continues. A 202 reply means that the server still does the work of an earlier request. Two servers do not run the same job.

### Separate data database

`DASH_DATA_MONGODB_URI` puts datasets, dashboards, and refresh records in a different database or on a different cluster. Set it before the first start. Dash records the location and does not start when the variable changes. Back up both databases at the same time.

## First account

This section is for an install with one organization and no email verification. The app starts with no users. The login page does not show a demo account.

There is no separate user-admin CLI. Accounts are created in the product:

1. Open the app. With no users, sign-in points at `/register`. The first account becomes the administrator.
2. Later people use the same registration form while **Settings → Allow new account registration** is on.
3. An administrator turns that setting off to keep the organization closed. Registration stays available while there are no users, so a fresh database can always create its first admin.
4. With registration closed, an administrator adds people from **Members**: enter an email, pick **User** or **Admin**, and share the sign-up link. Dash does not send email. A link works once and expires after 7 days.

`GET /api/auth/bootstrap` is public. It reports whether the organization still needs that first account, and whether registration is open.

## Sample company data (development)

Dash can write a realistic dataset into the data sources that you configured. The dataset is for Fernway, Inc., a fictional B2B SaaS company. It has 36 months of history that ends with the last full month. Use it to test dashboards, charts, and agents against real engines.

The numbers agree across sources. Finance MRR equals the subscriptions in the product database. Collections equal the successful charges. Each account id is the same in every source. At the standard size, Fernway grows from about $7M to about $35M ARR, with about 110% net revenue retention.

| Domain | Contents | Kinds, in order of preference |
| --- | --- | --- |
| Product database | Accounts, users, plans, subscriptions, subscription events | Postgres, MySQL, Oracle, BigQuery, MongoDB, Neo4j |
| Billing | Customers, invoices, charges, refunds, and disputes in the shape of a Stripe export | Postgres, MySQL, Oracle, BigQuery, MongoDB, Neo4j |
| Sales CRM | Sales reps, leads, opportunities, stage history | MySQL, Postgres, Oracle, BigQuery, MongoDB, Neo4j |
| Finance warehouse | GL entries, opex, headcount, MRR movements, SaaS KPIs | Snowflake, BigQuery, Postgres, MySQL, Oracle, MongoDB, Neo4j |
| Product analytics | Raw events, account usage, active users, feature adoption, cohort retention | BigQuery, Postgres, MySQL, Oracle, MongoDB, Neo4j |
| Marketing analytics | Campaigns, ad spend, web sessions, signup funnel | BigQuery, Postgres, MySQL, Oracle, MongoDB, Neo4j |
| Customer support | Tickets with conversations, CSAT, NPS, agents, incidents | MongoDB, Postgres, MySQL, Oracle, BigQuery, Neo4j |

Each domain goes to every usable source of the first kind on its list. Older sources are written first. A second source that points at the same database is not written again.

A seedable source whose kind wins no domain receives one domain. That domain is the best fit for the kind. The kind has the lowest index on its preference list. A tie follows the domain order in the table. Sources of one kind receive the same domain. The preferred source keeps the domain too.

A Postgres or BigQuery source receives one `fernway_<domain>` schema or dataset for each domain. A MongoDB source receives `<domain>_<table>` collections in its configured database. Each domain has raw tables and `mart_*` tables. Dash queries do not join or group rows, so the charts read the marts.

An Oracle source receives one table `fernway_<domain>_<table>` for each Fernway table. The table is in the connected schema. Dash queries that name with no schema prefix.

A MySQL source receives one database `fernway_<domain>` for each domain. The table `dash_seed_manifest` is in that database. Dash queries `fernway_<domain>.<table>`. The writer does not create tables in `mysql`, `sys`, `information_schema`, or `performance_schema`. You can point the source at the `mysql` database. The seed still uses the `fernway_<domain>` databases.

A Snowflake source receives one schema `fernway_<domain>` in the saved database. Tables keep the Fernway names. The table `dash_seed_manifest` is in that schema. Dash queries `fernway_<domain>.<table>`. The writer does not create a warehouse. It does not change the warehouse size.

Set the warehouse, the database, and the role on the Snowflake source. The role must be allowed to create a schema in that database. The password, the account, and the user come from the same saved source.

A Neo4j source receives one node label `<domain>_<table>` for each table. Relationships join rows that share an id. Each seeded node has the property `_dash_seed`. A second run deletes only those nodes. Dash reads a label as `node.<label>` and a relationship as `relationship.<type>`. A relationship row includes the start node and the end node. For a path or a group, pass read-only Cypher in `statement`. Neo4j also stores a commerce graph that the other writers do not store. Partners supply components, and customers order packages that use those components. One customer is Wave Studios.

To seed the local clusters:

1. Start the clusters with `pnpm test:services:start`.
2. In `.env`, set `MONGODB_URI=mongodb://dash:dash@127.0.0.1:27029/dash_app?authSource=admin` and `DEMO_ENVIRONMENT=true`.
3. Run `pnpm dev` and sign in as an administrator.
4. On **Data sources**, add these sources:
   - Postgres: `postgres://dash:dash@127.0.0.1:54329/fernway`
   - MongoDB: `mongodb://dash:dash@127.0.0.1:27029/fernway?authSource=admin`
   - BigQuery: project `dash`, API endpoint `http://127.0.0.1:9059`, and no default dataset
   - Neo4j: `bolt://neo4j:dash@127.0.0.1:17687/neo4j`
5. Open **Settings** and go to **Sample company data**. Choose **All sources** or one source. Select a size. Click **Seed data sources**.

All sources keeps the preference list. One source receives every domain. A source whose kind wins no domain receives its best-fit domain. **Remove sample data** drops the chosen source. All sources drops every seeded source.

**Start fresh** erases the recorded sample data for the chosen target. Then Dash seeds that target. Dash asks you to confirm. You cannot undo the erase.

The erase drops only objects that the manifest lists. One source does not erase rows that another source owns. All sources erases every seeded target.

Do not point a source at the `dash` fixture database. The adapter tests expect only their fixture tables there. The Postgres cluster creates an empty `fernway` database for this purpose. Use the **Small** size with the BigQuery emulator, because the emulator keeps all data in its 1 GiB of memory.

The Neo4j community image has one database. The adapter fixture uses that database too. The fixture script deletes every node when the container starts. Remove the sample data before you run the adapter tests. The question list is [Neo4j seed questions](docs/neo4j-seed-questions.md). The published answers use size **Small** and as-of `2026-11-01`.

### Hosted Neo4j demo

All sources gives Neo4j the Product database when Neo4j wins no domain. Choose the Neo4j source in Target data source to send every domain to it. You can also use the Neo4j command. The size is `small`. The as-of date is `2026-11-01`.

```bash
NEO4J_DEMO_URI='neo4j+s://<id>.databases.neo4j.io' \
NEO4J_DEMO_USER='<user>' \
NEO4J_DEMO_PASSWORD='<password>' \
pnpm --filter @dash/seed seed:neo4j-demo
```

The workflow `neo4j-demo-keepalive` runs a read query every day. Add the source in the demo with the name `Neo4j Demo Corp` and the `neo4j+s` URI. See [ADR 0023](docs/adr/0023-neo4j-demo-seed.md).

### Hosted Oracle demo

All sources gives Oracle the Product database when Oracle wins no domain. Use the Oracle command for the hosted demo. The size is `small`. The as-of date is `2026-11-01`. The database region for this demo is `us-sanjose-1`. The command does not store the region.

```bash
ORACLE_DEMO_HOST='<host>' \
ORACLE_DEMO_SERVICE_NAME='<service>' \
ORACLE_DEMO_USER='ADMIN' \
ORACLE_DEMO_PASSWORD='<password>' \
ORACLE_DEMO_WALLET_PEM='<pem>' \
ORACLE_DEMO_WALLET_PASSWORD='<wallet password>' \
pnpm --filter @dash/seed seed:oracle-demo
```

Set the user to `ADMIN`. `ORACLE_DEMO_WALLET_PEM` is the text of `ewallet.pem`. You can set `ORACLE_DEMO_PORT`. When you omit it, the port is `1522`.

In Dash, add an Oracle source. Set the name to `Oracle Demo Corp`. Set the host, the port `1522`, and the service name. Set the user to `ADMIN`. Turn TLS on. Paste `ewallet.pem` and the wallet password. Query `fernway_app_accounts` for the account table. See [ADR 0024](docs/adr/0024-oracle-demo-seed.md).

The run continues in the background. The panel shows each domain and its row count. When the run is complete, the shared **Fernway** workspace has six dashboards: Executive overview, Revenue & billing, Sales pipeline, Product engagement, Marketing performance, and Customer support. **Remove sample data** drops the data that the seeder wrote and deletes those dashboards.

Safety rules:

- The feature is off unless `DEMO_ENVIRONMENT=true`. `demo.dash.io` sets this value. The flag works in production.
- A seed run skips a data source when its database is not available. The run writes the other sources. BigQuery is one example.
- Only an administrator with a browser session can start a run. API tokens and MCP cannot.
- Dash writes only to `fernway_*` schemas and datasets, and to the MongoDB collections that its manifest records. A Neo4j source receives labels `<domain>_<table>` and `commerce_*`. An Oracle source receives tables `fernway_<domain>_<table>` in the connected schema. Each target holds a `dash_seed_manifest` record.
- Dash refuses a target that exists without that manifest. It examines every target before the first write.
- Dash replaces and drops only the tables that the manifest lists. It keeps any other table in a seeded schema or dataset, and it drops a schema or dataset only when it is empty.
- Dash refuses a MongoDB source that points at the Dash app database.
- Removal acts only on the database that received the data. If someone changes or deletes a source after a seed run, removal keeps its record until a data source points at that database again.
- While a seed or removal run is active, Dash refuses edits to and deletions of data sources. A new data source does not change a run that has started.
- Email addresses use the reserved `.example` domain, so no seeded address can reach a real mailbox.

The generator is in `packages/seed` (`@dash/seed`). It uses `@faker-js/faker` with a fixed seed, so the same month and size give the same data. See [ADR 0010](docs/adr/0010-dev-seed-data-sources.md).

## Feature checklist

Keep this list in sync as PRs land. Checked items are in the tree today.

### Platform

- [x] PNPM workspace monorepo
- [x] Node.js 24
- [x] Core types package (`@dash/core`)
- [x] Data adapter interface (`DataAdapter`)
- [x] Postgres adapter (`@dash/adapter-postgres`)
- [x] Local Docker Compose clusters for adapter tests (`pnpm test:services:start` / `test:services:stop`)
- [x] App deploy to `demo.dash.io` (Cloudflare Worker + container, GitHub Actions)
- [x] Website deploy to `dev.dash.io` (Cloudflare Worker + container, GitHub Actions)
- [x] MySQL adapter (`@dash/adapter-mysql`)
- [x] MariaDB adapter (`@dash/adapter-mariadb`)
- [x] SAP HANA adapter (`@dash/adapter-hana`)
- [x] MongoDB adapter (`@dash/adapter-mongodb`)
- [x] Google BigQuery adapter (`@dash/adapter-bigquery`)
- [x] Snowflake adapter (`@dash/adapter-snowflake`)
- [x] Databricks SQL adapter (`@dash/adapter-databricks`)
- [x] Redshift adapter (`@dash/adapter-redshift`)
- [x] Stripe adapter (`@dash/adapter-stripe`)
- [x] IBM Db2 adapter (`@dash/adapter-db2`)
- [x] Amazon OpenSearch adapter (`@dash/adapter-opensearch`)
- [x] Amazon DocumentDB adapter (`@dash/adapter-documentdb`)
- [x] CockroachDB adapter (`@dash/adapter-cockroachdb`)
- [x] Couchbase adapter (`@dash/adapter-couchbase`)
- [x] Neo4j adapter (`@dash/adapter-neo4j`)
- [x] Apache Cassandra adapter (`@dash/adapter-cassandra`)
- [x] Oracle adapter (`@dash/adapter-oracle`)
- [x] ClickHouse adapter (`@dash/adapter-clickhouse`)
- [x] DynamoDB adapter (`@dash/adapter-dynamodb`)
- [x] Elasticsearch adapter (`@dash/adapter-elasticsearch`)
- [x] Public website (`@dash/site`): open source and Dash Cloud pages, pricing
- [x] Dash Cloud accounts in `@dash/site`: waitlist, sign-in, sessions, account page
- [ ] Dash Cloud billing and hosted workspaces

### UX

- [x] Login and registration
- [x] User profile
- [x] One organization per instance, with multiple workspaces
- [x] Personal workspaces, private by default, with access for selected organization members
- [x] Shared workspaces that organization admins create and manage
- [x] Viewer and editor access, with workspace checks for dashboard API and MCP requests
- [x] Members: member list, User / Admin roles, invitation links
- [x] Settings
- [x] Dynamic dashboard pages
- [x] Datasets tab: a merged dataset, a merged label, a one-page preview, and provenance
- [x] Chart widgets (TanStack Charts)
- [x] Sortable and filterable tables (TanStack Table)
- [x] Data sources page (admin): add and remove sources (Postgres, MySQL, MariaDB, CockroachDB, IBM Db2, SAP HANA, Snowflake, MongoDB, Amazon DocumentDB, BigQuery, Databricks SQL, Redshift, Stripe, OpenSearch, Couchbase, Neo4j, Cassandra)
- [x] MCP merge tools: describe sources, propose a merge, run it after confirmation, and export the dataset
- [x] Demo seed: the Fernway sample company in Postgres, MongoDB, BigQuery, Neo4j, and Oracle sources (`DEMO_ENVIRONMENT`). Neo4j also stores a commerce graph.
- [ ] Real-time multi-user dashboard collaboration
- [x] Light, Dark, and System appearance, selected in the account panel

### API and agents

- [x] REST API
- [x] Session authentication (httpOnly cookie)
- [x] API tokens (hashed, scoped, expiring, revocable)
- [x] API users: more than one token for each API user, for rotation without downtime
- [x] Agents page: connect an MCP agent with OAuth or with a token
- [x] MCP server (`POST /mcp`) for charts and dashboards
- [x] MCP Apps tools for dashboards and single widgets. See [setup and host test steps](docs/mcp-apps.md).
- [x] Agent refresh tools, schedules, jobs, and the Refresh page. Local and non-demo hosts keep execution off. The demo host turns execution on at boot. See [Refresh tools for agents](docs/agents/refresh-tools.md) and [ADR 0044](docs/adr/0044-demo-refresh-execution.md).
- [x] Public health checks (`GET /healthz`, `GET /ping`) that verify the app database
- [x] OAuth for MCP clients (discovery, dynamic client registration, PKCE, refresh rotation)

## Design

The look follows [Ember](https://github.com/NYLLON-SOFTWARE/ember-cloudflare) (MIT), the same as Soldock: neutral grays, ink for the main action, thin borders, and almost no shadows. The app does not use the name, the logo, or the app icons of Ember. See [ADR 0017](docs/adr/0017-design-tokens-and-appearance.md).

### Tokens

The tokens are at the top of [`packages/web/src/styles/app.css`](packages/web/src/styles/app.css). The light values are on `:root`. The dark values are on `:root.dark`. Tailwind reads them through `@theme inline`, so `bg-background`, `text-muted-foreground`, and `border-border` follow the mode.

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--background` | `#ffffff` | `#171717` | The canvas: the content of a page, dialogs, the sign-in card |
| `--foreground` | `#171717` | `#f5f5f5` | Text |
| `--surface` | `#fafafa` | `#1c1c1c` | The sidebar, the top bar, table headers, notes in a card, the sign-in page |
| `--hover` | `#f2f2f2` | `#282828` | The hover and the current fill of a sidebar row, a menu item, or a button |
| `--row-hover` | `#f8f8f8` | `#202020` | The hover of a table row and of a dashboard card |
| `--card`, `--popover` | `#ffffff` | `#1c1c1c` | Cards, widgets, menus, and the account panel |
| `--border` | `#e5e5e5` | `#343434` | Each divider line |
| `--input` | `#d4d4d4` | `#404040` | The border of a text field |
| `--muted-foreground` | `#6b6b6b` | `#a3a3a3` | Secondary text and icons that are not current |
| `--primary`, `--primary-hover`, `--primary-foreground` | `#171717`, `#2e2e2e`, `#fafafa` | `#f5f5f5`, `#dedede`, `#171717` | The main button, the brand tile, the account avatar |
| `--ring` | `#737373` | `#a3a3a3` | The border and the ring of a text field with the focus |
| `--focus` | `#171717` | `#f5f5f5` | The 2px focus outline of each other control |
| `--link` | `#0066ef` | `#43abff` | Text links |
| `--positive` | `#166534` | `#4ade80` | Success text |
| `--negative` | `#b91c1c` | `#fca5a5` | Error text |
| `--destructive` | `#b91c1c` | `#b91c1c` | A destructive button, with white text |
| `--warning` | `#daa038` | `#efb146` | The color of a warning. The text of a warning is `--foreground` |
| `--chart-1` to `--chart-8` | blue `#2a78d6` first | blue `#3987e5` first | Chart series, in a fixed sequence |
| `--chart-grid` | `#ececec` | `#2a2a2a` | Chart grid lines |

- `--positive-soft`, `--negative-soft`, and `--warning-soft` are fills. `color-mix()` makes them from the color and `--background`. `--negative-border` and `--warning-border` are their borders.
- `--control`, `--control-hover`, `--control-border`, and `--field` are the fills of buttons and text fields. They have dark values, so a component needs no rule for dark mode.
- Radii: `--radius-lg` 10px (cards, dialogs), `--radius-md` 8px (buttons, fields, sidebar rows), and `--radius-sm` 6px (menu items). Only badges and avatars are round.
- Shadows: `--shadow-xs` (buttons, fields), `--shadow-menu` (menus), and `--shadow-dialog`. The sidebar, the drawer, cards, and widgets have no shadow.
- Text uses the system font stack. The interface text is 14px. The title of a page is 18px with weight 600, and the heading of a panel is 15px with weight 600. Table headers are 12px. The app loads no font file.
- Each number column, KPI value, and count uses tabular figures (`.tabular`).
- Use a token for each color. The theme removes the default Tailwind palette, so a class such as `text-rose-300` makes no CSS.

### Contrast

Each text color has a contrast ratio of 4.5:1 or more on each fill behind it, in the two modes. The lowest ratio is `--muted-foreground` on `--hover`: 4.76:1 in light mode and 5.84:1 in dark mode.

Known limit: the border of a text field (`--input`) has a low contrast on the canvas. The ratio is 1.48:1 in light mode and 1.73:1 in dark mode. This is less than the 3:1 of WCAG 1.4.11. Each field has a visible label. With the focus, the border changes to `--ring`, which has 4.74:1 in light mode and 7.11:1 in dark mode.

Three light chart colors (`--chart-3`, `--chart-4`, and `--chart-5`) have less than 3:1 on a white card. A chart with two or more series has a legend, and each chart has a tooltip with the values.

### Appearance

[`packages/web/src/lib/appearance.ts`](packages/web/src/lib/appearance.ts) keeps the Light, Dark, or System choice. The account panel at the bottom of the sidebar has the choice.

- The choice is in `localStorage`, with the key `dash:appearance`. A missing value or an unknown value gives System. If the browser refuses the storage, the app follows the device.
- The module sets the `dark` class, `data-appearance`, and `color-scheme` on `<html>`.
- The server sends the full page. An inline script in `<head>` applies the choice before the first paint, so the page does not show the wrong colors and then change. Dash sets no `script-src` policy. If you add one, allow this script with a hash or a nonce.
- The choice is a display setting of one browser. Thus it has no API.

### Icons

The icons are from [lucide-react](https://lucide.dev), with a stroke width of 1.75 (`ICON_STROKE` in `components/ui.tsx`). An icon is 14px to 20px.

### Layout

- The canvas (`--background`) has the content. The sidebar is on `--surface`, with a 1px line between the two. The content is not a card.
- The sidebar has the brand mark, the workspace switcher, the navigation groups **Analytics** and **Organization**, and the account button. The account panel has the name and the email address, the Appearance choice, the **Profile** link, and **Sign out**.
- A sidebar row is 36px high with a radius of 8px. The current row has the `--hover` fill.
- Each page starts with `PageHeader`: the title, one line of description, and the actions at the right.
- Settings, Profile, Members, Workspaces, API tokens, and Agents use panels. A panel has a heading (`.panel-title`) and a muted line (`.panel-note`). A card (`.card`) holds only a list or a form. Sign-in, register, invite, and the OAuth approval use one card of 420px on the surface, with fields and buttons 40px high.
- A widget is a card with a header row: the title at the left, the **Snapshot** label and the **Copy link** button at the right. A KPI card shows the **Snapshot** label above its value. A dashboard grid row is 56px. A chart fills its card. A KPI card shows its label at the top and its value at the bottom. From 360px to 900px, two KPI cards share a row, and the value gets smaller in a narrow card.
- The app has one breakpoint for the drawer: 900px. At 900px and below, a top bar has the menu button, and the sidebar opens as a drawer. Escape, the close button, and the backdrop close it.
- A dropdown is the `Select` of [`components/Select.tsx`](packages/web/src/components/Select.tsx). Use it in place of the native `<select>`. The button has the look of a text field. The list opens below the button on the menu panel, or above it when the window has more space there. The list is in `<body>`, so a dialog or a table does not cut it.
- At 900px and below, and for a touch screen (`pointer: coarse`), each control is 44px or more and text fields have 16px text. A checkbox keeps its size: the label around it is the 44px target.
- No page scrolls sideways at 360px. A table scrolls in its own container.
- `prefers-reduced-motion` stops the transitions.

## REST surface

Most routes require a session cookie or `Authorization: Bearer dash_live_…`. Bootstrap, register, login, invitation preview and accept, healthz, and ping are public. The OAuth discovery, registration, and token endpoints are also public.

In multi-tenant mode, a session request must name its organization in the `x-dash-organization-id` header. A token already contains the organization id.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/healthz` | Public. Confirms the app MongoDB is connected |
| GET | `/ping` | Public. Confirms the app MongoDB is connected |
| GET | `/api/auth/bootstrap` | Public. First-account setup and registration |
| POST | `/api/auth/register` | The first user becomes admin. Registration is closed when users exist and the switch is off. When the domain list is not empty, the email domain must be on that list. |
| POST | `/api/auth/invitation` | Public. Preview an invitation from its token |
| POST | `/api/auth/invitation/accept` | Public. Create the invited account and set `dash_session`. Works while registration is off |
| POST | `/api/auth/verify-email` | Public. Confirms an email address from its token and the password |
| POST | `/api/auth/password-reset/request` | Public. Sends a reset link. The reply is the same for each address |
| POST | `/api/auth/password-reset` | Public. Sets a new password from the token. Stops all sessions, tokens, and agents of the person |
| POST | `/api/auth/login` | Sets `dash_session` |
| POST | `/api/auth/logout` | |
| GET | `/api/auth/me` | |
| GET | `/api/account/organizations` | Session only. The organizations of the signed-in person |
| PATCH | `/api/users/me` | Profile / password |
| GET | `/api/members` | Everyone in the organization |
| PATCH | `/api/members/:id` | Change role. Admin session only. The last admin cannot be demoted |
| DELETE | `/api/members/:id` | Remove a member. Admin session only. Multi-tenant mode only |
| GET/POST | `/api/invitations` | Admin session only. POST returns the link token once, or sends it by email when email verification is on |
| DELETE | `/api/invitations/:id` | Revoke. Admin session only |
| GET/PATCH | `/api/settings` | PATCH is admin-only. `allowedEmailDomains` lists the email domains that can create accounts. An empty list allows every domain. |
| GET/POST | `/api/data-sources` | POST is admin-only |
| GET/PATCH/DELETE | `/api/data-sources/:id` | |
| GET | `/api/data-sources/:id/schema` | |
| POST | `/api/data-sources/:id/connect` | Connection test |
| POST | `/api/data-sources/:id/query` | Structured query |
| GET/POST/DELETE | `/api/dev-seed` | Answers 404 unless `DEMO_ENVIRONMENT` is `true`. Admin session only. GET returns the plan and the run state. POST starts a seed run, and DELETE starts a removal |
| GET/POST | `/api/workspaces` | Session only. POST requires an organization admin |
| PATCH | `/api/workspaces/:id` | Rename. Workspace manager session only |
| GET/PUT | `/api/workspaces/:id/members` | Workspace manager session only. PUT sets viewer/editor access or removes access with a null role |
| GET/POST | `/api/dashboards` | Selected workspace. POST requires editor access |
| GET | `/api/datasets` | Selected workspace. Lists merged datasets. The list has no rows |
| POST | `/api/datasets/import` | Selected workspace. An editor imports a merged dataset. The reply has the id, the name, the row count, the schema, and a Datasets tab link. See [Import a merged dataset](docs/dataset-import.md) |
| GET | `/api/datasets/:id` | Selected workspace. One dataset, with provenance and no rows |
| GET | `/api/datasets/:id/rows` | Selected workspace. One page of rows. `limit` is from 1 to 200 |
| GET/PATCH/DELETE | `/api/dashboards/:id` | Selected workspace. PATCH and DELETE require editor access |
| GET/POST | `/api/api-users` | Session only. GET lists your API users and their tokens. POST creates an API user in the selected workspace with its first token, shown once. Scopes are `read` and `write` |
| DELETE | `/api/api-users/:id` | Session only. Deletes the API user and revokes all of its tokens |
| POST | `/api/api-users/:id/tokens` | Session only. Issues one more token, shown once. An API user can have 10 active tokens |
| DELETE | `/api/api-users/:id/tokens/:tokenId` | Session only. Revokes one token |
| GET/POST | `/api/tokens` | Session only; token value shown once. POST issues agent tokens and requires the `mcp` scope |
| DELETE | `/api/tokens/:id` | Revoke |
| POST | `/api/system/tick` | Answers 404 unless `DASH_SCHEDULER` is `external`. Needs the scheduler secret. Starts the due work |
| GET/POST/PATCH/DELETE | `/operator/api/*` | Operator session only. Multi-tenant mode only |
| GET/POST | `/mcp` | Bearer token with `mcp` scope. A 401 has a `WWW-Authenticate` challenge that points to the OAuth metadata |
| GET | `/.well-known/oauth-protected-resource` | Public. RFC 9728 metadata for `/mcp`. Also served at `/.well-known/oauth-protected-resource/mcp` |
| GET | `/.well-known/oauth-authorization-server` | Public. RFC 8414 metadata |
| POST | `/oauth/register` | Public. RFC 7591 dynamic client registration |
| GET | `/oauth/authorize` | Consent page. The signed-in user creates the agent |
| POST | `/oauth/token` | Public. Exchanges a code (PKCE S256) or a refresh token |
| GET/POST | `/api/oauth/authorize` | Session only. The consent page checks the request and records the decision |

## Organizations and workspaces

Members, organization settings, invitations, and data sources belong to one organization. A server can hold one organization or many. See [Organizations](#organizations).

Each user receives a personal workspace. Only its owner has access at first. The owner can share it with existing organization members.
Organization admins can create shared workspaces and manage their access. Admins cannot access another person's personal workspace without an explicit grant.
Viewers can read dashboards. Editors can create, change, and delete dashboards. Workspace managers control names and access.
A merged dataset belongs to one workspace. A viewer can list it and preview one page. An editor can import it.

Select a workspace in the sidebar. Open **Workspaces** to manage access or copy a workspace link.
A link retains the selected workspace, but it does not grant access. Without a workspace in the URL, Dash opens your personal workspace.

Data sources remain available throughout the organization. Only organization admins can add, change, or remove them.
Workspace privacy protects dashboards; it does not restrict access to data sources.

Session API clients select a workspace with the `X-Dash-Workspace-Id` header. Without that header, dashboard requests use the user's personal workspace.
New API tokens bind to the workspace selected at creation. Tokens cannot select another workspace. Each request checks current membership and token scopes.
An API user acts as the person who created it. It can use dashboards only in its workspace. Data sources follow the organization access of that person. See [ADR 0016](docs/adr/0016-api-users-and-token-rotation.md).
This change does not migrate existing dashboards or tokens. See [ADR 0009](docs/adr/0009-organization-workspaces.md).

## MCP

Open **Agents** (`/agents`). Connect an agent with OAuth or with a token. Each agent uses one workspace.

To connect with OAuth, do these steps:

1. Copy the MCP URL from the Agents page. The URL uses the current site address and the `/mcp` path.
2. Give the URL to your agent, for example as a ChatGPT connector. Select OAuth as the authentication.
3. The agent opens Dash in your browser. Sign in if Dash asks.
4. Set the agent name and the workspace. Select **Create dashboards and add charts** to give the agent `write`.
5. Select **Create agent**. Dash creates the agent and sends you back to the agent.

The agent finds the OAuth settings itself, and it registers itself as an OAuth client. An OAuth access token expires after one hour, and the agent gets a new one with its refresh token. Each refresh token works once. The agent stops after 90 days without a refresh. An OAuth access token works only at `/mcp`. Dash finds its public address from `X-Forwarded-Proto` and `X-Forwarded-Host`. Set `DASH_PUBLIC_URL` when the reverse proxy does not send these headers. See [ADR 0014](docs/adr/0014-mcp-oauth.md).

To connect with a token, issue an agent token on the Agents page. The token has the `read` and `mcp` scopes. Select **Create dashboards and add charts** to add `write`. New tokens use the selected workspace and expire after 90 days. Set the client authorization header to `Authorization: Bearer <token>`.

The Agents page lists OAuth agents and API tokens with the `mcp` scope. Revoke an agent on the Agents page. The old `/agent-tokens` path opens the Agents page. Tools include `list_data_sources`, `get_schema`, `query_data`, `list_dashboards`, `get_dashboard`, `create_dashboard`, and `add_chart_widget`. Refresh tools are in [Refresh tools for agents](docs/agents/refresh-tools.md).

For Neo4j, `query_data` accepts `statement` and `parameters`. Use it for a path or a group. The adapter rejects a write. Set `limit` from 1 to 10000. The default is 1000.

`add_chart_widget` adds a live chart or a snapshot chart:

- A live chart has `dataSourceId` and `resource`. Dash runs its query each time that the chart renders.
- A Neo4j live chart has `dataSourceId` and `statement`. `statement` is read-only Cypher. Dash runs that statement each time the chart opens.
- A snapshot chart has `rows` that the agent calculated, for example 24 hourly averages. Dash saves up to 1,000 rows, or 256 KiB of JSON, with the chart. The snapshots on one dashboard can use 2 MiB in total. The rows do not refresh, and the chart shows a **Snapshot** label with the save date.

`create_dashboard`, `get_dashboard`, and `list_dashboards` return a `dashboardUrl`, and a `widgetUrl` for each widget. `add_chart_widget` also returns `widgetId` and `chartUrl`. The links use the public address of Dash.

A widget link opens a view of the dashboard that shows only that widget. The widget can be a chart, a table, or a KPI. To show more than one widget, put their ids in the `widgets` value of the link, with commas between them. Each widget card has a **Copy link** button. A link opens only for a signed-in member of the workspace. See [ADR 0015](docs/adr/0015-snapshot-charts-and-links.md).

## Scripts

| Command | |
| --- | --- |
| `pnpm dev` | Start `@dash/web` |
| `pnpm org create\|list\|single` | Create or list organizations, or return to one organization |
| `pnpm org check` | List the data sources that stop in multi-tenant mode |
| `pnpm org verify` | Mark the email address of an account as confirmed |
| `pnpm org operator` | Make a one-time link for a new operator, or remove an operator |
| `pnpm dev:site` | Start the public website (`@dash/site`) on port 3001 |
| `pnpm lint` | Biome lint and format check (`@dash/site`) |
| `pnpm test:services:start` | Start warehouse clusters (Docker Compose) |
| `pnpm test:services:stop` | Stop clusters and delete their data |
| `pnpm test:shutdown` | Send SIGTERM to the built `@dash/web` server and make sure that it exits. Run `pnpm --filter @dash/web build` and start the clusters first |
| `pnpm test` | Run package tests. Adapter tests and `@dash/web` app-database tests use the clusters |
| `pnpm typecheck` | TypeScript across workspaces |
| `pnpm build` | Production build |
| `pnpm deploy:demo` | `wrangler deploy` of the app Worker and container (`demo.dash.io`) |
| `pnpm deploy:dev` | `wrangler deploy` of the website Worker and container (`dev.dash.io`) |

## Adapter test clusters

Postgres, MySQL, MariaDB, MongoDB, BigQuery, Databricks SQL, Redshift, Stripe, OpenSearch, DocumentDB, CockroachDB, Couchbase, Neo4j, Cassandra, Oracle, ClickHouse, DynamoDB, and Elasticsearch adapter tests run against the Compose cluster.

`@dash/merge` also uses the Postgres, MySQL, MongoDB, and ClickHouse clusters. The cross-dialect tests create the database `merge_cross` and drop it at the end. They do not change the fixture tables in `dash`. Each case runs on the in-memory engine and on the DuckDB engine. See [ADR 0028](docs/adr/0028-duckdb-merge-engine.md). Agents call the merge tools over MCP. The tool reference is [Merge tools for agents](docs/agents/merge-tools.md). The Redshift service is a PostgreSQL wire-protocol stand-in. The Stripe service is a list-API fixture. The OpenSearch service is the official OpenSearch image with the security plugin off. The DocumentDB service is a MongoDB wire-protocol stand-in with TLS. Amazon DocumentDB has no local image. CockroachDB is a single secure node. Oracle Database Free is the `oracle` service. ClickHouse is the `clickhouse` service. DynamoDB Local is the `dynamodb` service. Dataset export tests use the `dynamodb-export` service. Add the next local engine beside them in `docker-compose.test.yml` when that adapter can run here.

IBM Db2 tests run in process. The community image `icr.io/db2_community/db2` does not fit this CI job. The image needs about 7 GB of disk and about 4 GB of memory. The container needs privileged mode. The first start takes several minutes.

SAP HANA has no cluster. SAP HANA Express is too large for CI. The SAP HANA tests use a fake driver.

```bash
pnpm test:services:start
pnpm test
pnpm test:services:stop
```

`test:services:start` waits until each cluster is healthy. `test:services:stop` removes containers and volumes, so the next start reloads fixture SQL.

| | Postgres | MySQL | MariaDB | MongoDB | Redshift |
| --- | --- | --- | --- | --- | --- |
| URL | `postgres://dash:dash@127.0.0.1:54329/dash` | `mysql://dash:dash@127.0.0.1:33029/dash` | `mariadb://dash:dash@127.0.0.1:33039/dash` | `mongodb://dash:dash@127.0.0.1:27029/dash?authSource=admin` | `redshift://dash:dash@127.0.0.1:54399/dash` |
| Host | `127.0.0.1` | `127.0.0.1` | `127.0.0.1` | `127.0.0.1` | `127.0.0.1` |
| Port | `54329` | `33029` | `33039` | `27029` | `54399` |
| Database | `dash` | `dash` | `dash` | `dash` | `dash` |
| User | `dash` | `dash` | `dash` | `dash` | `dash` |
| Password | `dash` | `dash` | `dash` | `dash` | `dash` |

Databricks SQL listens at `http://127.0.0.1:14439` with token `dash`, warehouse `dash`, catalog `dash`, and schema `analytics`. Stripe listens at `http://127.0.0.1:12119`. OpenSearch listens at `http://127.0.0.1:9209`. The security plugin is off, so the cluster does not check a password. DocumentDB listens at `mongodb://dash:dash@127.0.0.1:27099/dash?authSource=admin` with TLS. After the cluster starts, the test CA is `docker/documentdb/runtime/ca.pem`. Pass that file as `caBundle`. An empty CA bundle uses the Amazon RDS global bundle. CockroachDB listens on `127.0.0.1:26229`. The user and the password are `dash`, and the database is `dash`. The CA file is `/tmp/dash-test-cockroach-certs/ca.crt`. Couchbase listens at `couchbase://dash:dashdash@127.0.0.1:11299/dash?scope=analytics&network=external`. The bucket is `dash` and the scope is `analytics`. The password has 8 characters because Community Server requires at least 6. Neo4j listens at `bolt://neo4j:dash@127.0.0.1:17687`. The database name is `neo4j`. Cassandra listens at `127.0.0.1:39042`. The user is `dash`. The password is `dash`. The keyspace is `dash`. The local data center is `datacenter1`. Oracle listens at `oracle://dash:Dash_test1@127.0.0.1:15219/FREEPDB1`. ClickHouse listens at `http://127.0.0.1:18123` (`clickhouse://dash:dash@127.0.0.1:18123/dash?ssl=false`). DynamoDB Local listens at `http://127.0.0.1:8009` with access key `dash`, secret `dashsecret`, and region `us-east-1`. Dataset export tests listen at `http://127.0.0.1:8019`. Elasticsearch listens at `http://dash:dash_test@127.0.0.1:9219`.

Override the Postgres endpoint with `DASH_TEST_POSTGRES_HOST`, `DASH_TEST_POSTGRES_PORT`, `DASH_TEST_POSTGRES_DATABASE`, `DASH_TEST_POSTGRES_USER`, and `DASH_TEST_POSTGRES_PASSWORD`. Override MySQL with `DASH_TEST_MYSQL_HOST`, `DASH_TEST_MYSQL_PORT`, `DASH_TEST_MYSQL_DATABASE`, `DASH_TEST_MYSQL_USER`, and `DASH_TEST_MYSQL_PASSWORD`. Override MariaDB with `DASH_TEST_MARIADB_HOST`, `DASH_TEST_MARIADB_PORT`, `DASH_TEST_MARIADB_DATABASE`, `DASH_TEST_MARIADB_USER`, and `DASH_TEST_MARIADB_PASSWORD`. Override MongoDB with `DASH_TEST_MONGODB_HOST`, `DASH_TEST_MONGODB_PORT`, `DASH_TEST_MONGODB_DATABASE`, `DASH_TEST_MONGODB_USER`, `DASH_TEST_MONGODB_PASSWORD`, and `DASH_TEST_MONGODB_AUTH_SOURCE`. Override Databricks SQL with `DASH_TEST_DATABRICKS_HOST`, `DASH_TEST_DATABRICKS_PORT`, `DASH_TEST_DATABRICKS_HTTP_PATH`, `DASH_TEST_DATABRICKS_TOKEN`, `DASH_TEST_DATABRICKS_WAREHOUSE`, `DASH_TEST_DATABRICKS_CATALOG`, and `DASH_TEST_DATABRICKS_SCHEMA`. Override Redshift with `DASH_TEST_REDSHIFT_HOST`, `DASH_TEST_REDSHIFT_PORT`, `DASH_TEST_REDSHIFT_DATABASE`, `DASH_TEST_REDSHIFT_USER`, and `DASH_TEST_REDSHIFT_PASSWORD`. Override Stripe with `DASH_TEST_STRIPE_HOST`, `DASH_TEST_STRIPE_PORT`, and `DASH_TEST_STRIPE_KEY`. Override OpenSearch with `DASH_TEST_OPENSEARCH_NODE`, or with `DASH_TEST_OPENSEARCH_HOST` and `DASH_TEST_OPENSEARCH_PORT`. Override DocumentDB with `DASH_TEST_DOCUMENTDB_HOST`, `DASH_TEST_DOCUMENTDB_PORT`, `DASH_TEST_DOCUMENTDB_DATABASE`, `DASH_TEST_DOCUMENTDB_USER`, `DASH_TEST_DOCUMENTDB_PASSWORD`, `DASH_TEST_DOCUMENTDB_AUTH_SOURCE`, and `DASH_TEST_DOCUMENTDB_CA_FILE`. Override CockroachDB with `DASH_TEST_COCKROACHDB_HOST`, `DASH_TEST_COCKROACHDB_PORT`, `DASH_TEST_COCKROACHDB_DATABASE`, `DASH_TEST_COCKROACHDB_USER`, `DASH_TEST_COCKROACHDB_PASSWORD`, and `DASH_TEST_COCKROACHDB_CA`. Override Couchbase with `DASH_TEST_COUCHBASE_HOST`, `DASH_TEST_COUCHBASE_PORT`, `DASH_TEST_COUCHBASE_BUCKET`, `DASH_TEST_COUCHBASE_SCOPE`, `DASH_TEST_COUCHBASE_USER`, `DASH_TEST_COUCHBASE_PASSWORD`, and `DASH_TEST_COUCHBASE_NETWORK`. Override Neo4j with `DASH_TEST_NEO4J_HOST`, `DASH_TEST_NEO4J_PORT`, `DASH_TEST_NEO4J_DATABASE`, `DASH_TEST_NEO4J_USER`, and `DASH_TEST_NEO4J_PASSWORD`. Set `DASH_TEST_CASSANDRA_HOST`, `DASH_TEST_CASSANDRA_PORT`, `DASH_TEST_CASSANDRA_KEYSPACE`, `DASH_TEST_CASSANDRA_USER`, `DASH_TEST_CASSANDRA_PASSWORD`, or `DASH_TEST_CASSANDRA_LOCAL_DC` to override the Cassandra cluster. Override Oracle with `DASH_TEST_ORACLE_HOST`, `DASH_TEST_ORACLE_PORT`, `DASH_TEST_ORACLE_DATABASE`, `DASH_TEST_ORACLE_USER`, and `DASH_TEST_ORACLE_PASSWORD`. `DASH_TEST_ORACLE_DATABASE` is the service name. Override ClickHouse with `DASH_TEST_CLICKHOUSE_HOST`, `DASH_TEST_CLICKHOUSE_PORT`, `DASH_TEST_CLICKHOUSE_DATABASE`, `DASH_TEST_CLICKHOUSE_USER`, and `DASH_TEST_CLICKHOUSE_PASSWORD`. Override DynamoDB with `DASH_TEST_DYNAMODB_HOST`, `DASH_TEST_DYNAMODB_PORT`, `DASH_TEST_DYNAMODB_REGION`, `DASH_TEST_DYNAMODB_ACCESS_KEY_ID`, and `DASH_TEST_DYNAMODB_SECRET_ACCESS_KEY`. Override the export cluster with `DASH_TEST_DYNAMODB_EXPORT_HOST` and `DASH_TEST_DYNAMODB_EXPORT_PORT`. Override Elasticsearch with `DASH_TEST_ELASTICSEARCH_HOST`, `DASH_TEST_ELASTICSEARCH_PORT`, `DASH_TEST_ELASTICSEARCH_USER`, and `DASH_TEST_ELASTICSEARCH_PASSWORD`. The port values are the host ports Compose publishes. Databricks token, warehouse, catalog, and schema are passed into the container; the HTTP path has to use that warehouse id. The Stripe key is passed into the fixture as `DASH_STRIPE_KEY`. These credentials are for the local test clusters only.

## Architecture notes

- [ADR 0001](docs/adr/0001-monorepo-architecture.md) — workspace layout
- [Data adapters](docs/data-adapters.md) — adding a warehouse adapter
- [ADR 0002](docs/adr/0002-charting-library.md) — original ECharts renderer (superseded)
- [ADR 0003](docs/adr/0003-api-tokens.md) — sessions, tokens, encryption
- [ADR 0004](docs/adr/0004-tanstack-charts.md) — TanStack Charts + `ChartSpec`
- [ADR 0005](docs/adr/0005-adapter-test-clusters.md) — adapter tests use local clusters
- [ADR 0006](docs/adr/0006-dev-workers-container.md) — app Worker and container
- [ADR 0007](docs/adr/0007-mongodb-app-state.md) — app state in MongoDB
- [ADR 0008](docs/adr/0008-team-invitations.md) — members and invitations
- [ADR 0011](docs/adr/0011-public-website.md) — public website (Next.js)
- [ADR 0012](docs/adr/0012-dash-cloud-accounts.md) — Dash Cloud accounts in the public website
- [ADR 0026](docs/adr/0026-passwordless-sign-in.md) — Dash Cloud sign-in link and code
- [ADR 0013](docs/adr/0013-demo-host-and-dev-website.md) — the app on demo.dash.io, the website on dev.dash.io
- [ADR 0017](docs/adr/0017-design-tokens-and-appearance.md) — design tokens, appearance, and the app shell
- [Refresh tools for agents](docs/agents/refresh-tools.md) — connect an agent, choose a role, and call the refresh tools
- [Refresh operating cost assessment](docs/refresh/operating-cost-assessment.md) — agent costs and platform costs
- [Refresh production readiness](docs/refresh/production-readiness.md) — switch, scheduler, rollback, and leftover data
- [Refresh Definition of Done matrix](docs/refresh/dod-test-matrix.md) — each Definition of Done item and its test
- [ADR 0030](docs/adr/0030-agent-refresh-architecture.md) — agent refresh architecture
- [ADR 0037](docs/adr/0037-refresh-page.md) — Refresh page
- [ADR 0038](docs/adr/0038-cloud-compute-provider.md) — compute for each Cloud instance
- [ADR 0039](docs/adr/0039-cloud-outbound-networking.md) — outbound network for Cloud compute
- [ADR 0040](docs/adr/0040-cloud-control-plane.md) — control plane for Cloud instances
- [ADR 0041](docs/adr/0041-cloud-mcp-gateway.md) — ChatGPT plugin and MCP gateway
- [ADR 0042](docs/adr/0042-cloud-cold-start-and-cost.md) — cold start and cost estimates
- [ADR 0043](docs/adr/0043-cloud-instance-provisioning.md) — Cloud instance registry and provision
- [ADR 0044](docs/adr/0044-demo-refresh-execution.md) — demo refresh execution
- [ADR 0045](docs/adr/0045-refresh-failure-records.md) — refresh failure records
- [ADR 0046](docs/adr/0046-cloud-instance-operations.md) — Cloud instance operations
- [ADR 0047](docs/adr/0047-cloud-mcp-gateway.md) — Cloud MCP gateway
- [ADR 0048](docs/adr/0048-multi-tenancy.md) — many organizations in one server
- [Cloud instance tools](docs/agents/cloud-instance-tools.md) — MCP tools for Cloud instances
- [Cloud gateway for agents](docs/agents/cloud-gateway.md) — connect an MCP client to the Cloud gateway
- [Cloud Phase 2](docs/cloud/phase-2.md) — Phase 2 scope and production needs
- [Cloud Phase 3](docs/cloud/phase-3.md) — Phase 3 scope and production needs
- [Cloud validation summary](docs/cloud/validation-summary.md) — plan assumptions and evidence

## Deploys

A push to `main` starts two deploys. Each deploy is a Cloudflare Worker in front of one container. You can also start a workflow manually. The deploy job runs only when the ref is `main`.

| Host | Package | Workflow | Wrangler config | Worker |
| --- | --- | --- | --- | --- |
| `demo.dash.io` | `@dash/web` (the app) | `deploy-demo.yml` | `wrangler.jsonc` | `dash-development` |
| `dev.dash.io` | `@dash/site` (the website) | `deploy-dev.yml` | `wrangler.site.jsonc` | `dash-site-development` |

The two workflows use the same GitHub Actions secrets:

| Secret | |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Workers Scripts edit, Containers edit, and DNS edit on the `dash.io` zone |
| `CLOUDFLARE_ACCOUNT_ID` | Account that owns the Workers |

`pnpm deploy:demo` and `pnpm deploy:dev` run the same deploys from your computer. `pnpm deploy` is pnpm's own command and does not run these scripts. Docker has to be running. See [ADR 0013](docs/adr/0013-demo-host-and-dev-website.md).

### App on demo.dash.io

`.github/workflows/deploy-demo.yml` runs `wrangler deploy`. Wrangler builds `Dockerfile`, pushes the image, and attaches the Worker to `https://demo.dash.io`. `workers.dev` is off.

The container runs `node .output/server/index.mjs` from `@dash/web`. One instance named `dev` serves the host. Users, sessions, and saved data sources are stored in the MongoDB database named by `MONGODB_URI`, so they survive container sleep and the next image. The demo user is not seeded. Put Cloudflare Access in front of the hostname if the demo host should not be public.

Cloudflare sends SIGTERM to the container when it sleeps and when a new image rolls out. The Node server then stops its listener and closes the MongoDB client and the cached data-source adapters, so the process exits. If a handle keeps the process alive for 10 seconds after the server closes, the server exits with code 1. A process that stays alive with no listener causes `Error proxying request to container` on each request.

The workflow deploys the `dash-development` Worker without its secrets. After that first deploy, set them on that Worker:

```bash
pnpm exec wrangler secret put DASH_SECRET
pnpm exec wrangler secret put MONGODB_URI
pnpm exec wrangler secret put RESEND_API_KEY
```

`wrangler.jsonc` sets `EMAIL_FROM` to `hello@dash.io`. Resend must have `dash.io` as a verified domain.

The demo holds many organizations. Make a link for the first operator with `pnpm org operator`. See [Operators](#operators).

Until each secret is set, requests to `demo.dash.io` return 500. Later deploys leave the secrets in place. `DASH_SECRET` encrypts saved data-source credentials and must not be `change-me-in-production`. `MONGODB_URI` is the MongoDB connection string for app state and must name a database (`mongodb://…/dash` or `mongodb+srv://…/dash`). Atlas SCRAM users live in `admin`; omit `authSource` and Dash authenticates there. Grant that user `readWrite` on each database that starts with that name. Dash creates two databases for each organization, so `readWriteAnyDatabase` on a separate cluster is the simplest choice.

Cloudflare logging is on for the Worker and the container. The Worker sends Workers Logs: one invocation log per request (method, URL, status, and headers) and its own structured lines. Those are `request blocked` with the reason when a secret is missing, `container started`, and `container stopped` or `container crashed` with the exit code. The container sends whatever the Node server writes to stdout and stderr. In the Cloudflare dashboard, Worker logs are under Workers & Pages → `dash-development` → Logs. Container logs are under Containers → `dash-development-dashcontainer`. Stream the Worker's logs live with:

```bash
pnpm exec wrangler tail dash-development
```

### Website on dev.dash.io

`.github/workflows/deploy-dev.yml` runs `wrangler deploy --config wrangler.site.jsonc`. Wrangler builds `Dockerfile.site`, pushes the image, and attaches the Worker to `https://dev.dash.io`. `workers.dev` is off.

The container runs the standalone Next.js server of `@dash/site` (`node packages/site/server.js`). One instance named `dev` serves the host. The Worker adds `X-Robots-Tag: noindex, nofollow` to each response, so search engines do not index this copy of the website.

The marketing pages work immediately after the first deploy. The waitlist and sign-in need the Dash Cloud database. Set it on the `dash-site-development` Worker:

```bash
pnpm exec wrangler secret put DASH_CLOUD_MONGODB_URI --config wrangler.site.jsonc
```

`DASH_CLOUD_MONGODB_URI` must name a database (`mongodb+srv://…/dash_cloud`). Use a database that is not the app database of a Dash instance. Later deploys do not remove the secret.

Password sign-in needs no other secret. The sign-in link stays off until you set four more secrets on the same Worker:

```bash
printf '%s' 'true' | pnpm exec wrangler secret put AUTH_PASSWORDLESS --config wrangler.site.jsonc
pnpm exec wrangler secret put RESEND_API_KEY --config wrangler.site.jsonc
pnpm exec wrangler secret put EMAIL_FROM --config wrangler.site.jsonc
pnpm exec wrangler secret put BETTER_AUTH_SECRET --config wrangler.site.jsonc
```

`EMAIL_FROM` is the From address, for example `Dash Cloud <login@dash.io>`. `BETTER_AUTH_SECRET` needs 32 or more characters. Generate it with `openssl rand -base64 32`. The app Worker `dash-development` has its own `RESEND_API_KEY`, and `wrangler.jsonc` sets its `EMAIL_FROM`. A missing key does not stop the site. The send fails with a clear message. See [ADR 0026](docs/adr/0026-passwordless-sign-in.md).

Cloudflare logs are on for this Worker and its container also. Worker logs are under Workers & Pages → `dash-site-development` → Logs. Container logs are under Containers → `dash-site-development-sitecontainer`. Next.js exits with code 143 when Cloudflare stops the instance, and the Worker logs that exit as `container stopped`.

## License

MIT. See [LICENSE](LICENSE).
