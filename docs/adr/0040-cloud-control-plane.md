# ADR 0040: Control plane for Dash Cloud instances

## Status

Proposed. This ADR does not approve a price. This ADR does not approve new spend.
Cooper must approve each item that needs new spend.

Date of the official document check: December 28, 2026.

## Later decision

On December 27, 2026, Cooper decided that Dash Cloud uses Cloudflare only.
The Cloud Run and Cloud NAT parts of this ADR are superseded.
Cooper also decided that each instance uses a hostname under the Dash domain.
The custom-domain and Cloudflare for SaaS parts of this ADR are superseded.
See [ADR 0043](0043-cloud-instance-provisioning.md).

## Context

The architecture plan uses:

- Cloudflare Workers for hostname lookup and forward.
- Durable Objects for coordination of each instance.
- Workflows for multi-step lifecycle work.
- Queues for asynchronous jobs.
- MongoDB Atlas with one logical database and scoped credentials for each instance.
- Cloudflare R2 for archives.
- Wildcard DNS, and Cloudflare for SaaS for customer hostnames.

This repository already uses Workers, Durable Objects, and MongoDB.
It does not use Workflows, Queues, R2, wildcard Cloud hostnames, or Cloudflare for SaaS.

Dash Cloud accounts live in `@dash/site`.
The account database is `DASH_CLOUD_MONGODB_URI`.
That database is separate from the app state of a Dash instance.
See [ADR 0012](0012-dash-cloud-accounts.md).

A Cloud account does not open a hosted workspace yet.
The first user of a Dash instance can still register as admin when the user count is 0.
See `packages/web/src/server/services/account-policy.ts`.
The plan says to disable public first-admin registration for a managed instance.
That change is not in the current code.

## Options

1. Build the control plane on the Cloudflare products in the plan.
2. Build lifecycle work in the Next.js Cloud API only, with no Workflows and no Queues.
3. Put the registry in the existing Cloud MongoDB database.
4. Put the registry in Durable Object storage or in D1.

## Decision

Proposed:

- Keep Workers as the route layer.
- Keep one Durable Object as the coordinator of each Dash instance.
- Use Workflows for provision, upgrade, archive, and restore.
- Use Queues for work that can wait, such as archive export.
- Keep the instance registry in MongoDB, next to Cloud accounts, unless a later ADR moves it.
- Give each Dash instance one logical database and one database user with `readWrite` on that database only.
- Store archives in R2 after Cooper approves the R2 subscription.
- Keep management traffic on the Cloud API.
  Do not send management traffic into a customer container.

Needs Cooper's approval:

- An R2 subscription, if the account does not already have one.
- Atlas capacity above the current cluster, including a dedicated cluster.
- Cloudflare for SaaS use above the included hostname count, and any Enterprise add-on.
- Any Workflows or Queues usage that exceeds included amounts and creates a bill.
- A new observability vendor, including SigNoz.

This spike does not approve Stripe work.
Billing stays a later phase.

## Findings

### What the repository already uses

| Piece | In the repository now | Notes |
| --- | --- | --- |
| Workers | Yes | `dash-development` and `dash-site-development` |
| Durable Objects | Yes | One SQLite-backed class for each container |
| Containers | Yes | One instance for the demo, one for the website |
| MongoDB app state | Yes | `MONGODB_URI` on the app Worker |
| Cloud accounts MongoDB | Yes | `DASH_CLOUD_MONGODB_URI` on the site Worker |
| Workflows | No | Not in Wrangler files |
| Queues | No | Not in Wrangler files |
| R2 | No | Not in Wrangler files |
| Wildcard `*.dash.io` route | No | Routes are `demo.dash.io` and `dev.dash.io` |
| Cloudflare for SaaS | No | Not in this repository |
| Instance registry | No | Cloud organizations have no instance record |

The deploy workflows show that the project already uses a Cloudflare account.
This spike did not open the Cloudflare dashboard.
The live Workers plan, R2 subscription, and Atlas tier are unknown.

### Workers, Durable Objects, Workflows, and Queues

Workers and Durable Objects already fit the current deploys.
Containers require Workers Paid.
Durable Objects with SQLite storage are available on Workers Free and Workers Paid.

Workflows are available on Workers Free and Workers Paid.
Workflows keep state across steps and can retry a failed step.
That model fits provision and restore.

Queues are available on Workers Free and Workers Paid.
Queues can retry a message and can use a dead-letter queue.

These four products can sit on the same Cloudflare account as the current Workers.
They are not new vendors.
They can still create usage charges after included amounts.

Published list prices, not Dash prices:

- Workers Paid minimum: $5 each month.
- Workflows on Workers Paid include 500,000 steps and 1 GB-month of storage.
- Queues on Workers Paid include 1,000,000 operations each month.

This ADR does not treat those included amounts as a budget.

### Atlas logical database for each instance

[ADR 0007](0007-mongodb-app-state.md) already stores one Dash instance in one MongoDB database.
The URI names that database.
The user needs `readWrite` on that database.

A logical database for each Cloud instance matches the current app.
The registry must record the cluster and the database name.

Atlas limits that matter:

| Limit | Official value |
| --- | --- |
| Database users for each project | 500 |
| Access list entries for each project | 200 |
| Clusters for each project | 25 |
| Free cluster connections | 500 |
| Free cluster databases | 100 |
| Free cluster collections | 500 total |
| Free cluster storage | 0.5 GB |
| Flex cluster connections | 500 |
| Flex cluster databases | 100 |
| Flex cluster collections | 500 total |
| Flex cluster storage | 5 GB |
| M10 connections for each node | 1,500 in the Atlas example |
| M10 new connections for each second on each node | 15 |
| M10 recommended collections and indexes | 5,000 |

The Atlas limits page says to choose the cloud provider for the exact connection table.
The example on that page uses 1,500 connections for each M10 node.
Atlas reserves 10 connections on each node in that example.

A Free or Flex cluster cannot host many Cloud instances.
The collection cap of 500 is the first hard stop.
Private endpoints also need a dedicated cluster.
A Free or Flex database name can have at most 38 bytes.

`packages/web/src/server/db.ts` names 22 collections for one instance:

`users`, `sessions`, `api_tokens`, `api_users`, `oauth_clients`, `oauth_codes`, `invitations`, `settings`, `data_sources`, `dashboards`, `datasets`, `dataset_rows`, `schema_snapshots`, `dependency_edges`, `refresh_policies`, `refresh_jobs_v2`, `widget_snapshots`, `agent_credentials`, `refresh_schedules`, `refresh_history`, `refresh_audit`, `workspaces`.

Those collections also create indexes.
Atlas counts collections and indexes together in the recommended maximum.

The Node driver default `maxPoolSize` is 100.
`packages/web/src/server/db.ts` does not set `maxPoolSize`.
One awake instance can open up to 100 app-state pool connections to a host, plus monitor sockets.

If 15 instances stay awake and each pool grows to 100, the pool sockets alone reach 1,500.
That number equals the M10 example limit for one node.
This is an estimate from the driver default and the Atlas example.
It is not a measurement.
A wake of many instances at once can also hit the M10 rate of 15 new connections for each second on each node.

A later change must set a lower pool size for Cloud instances.
The registry must place databases on clusters from measured connection and collection counts.

The 500 database-user limit caps scoped users in one project.
One user for each instance reaches that cap at 500 instances, unless the operator adds projects.

### R2 for archives

R2 needs an R2 subscription on the Cloudflare account.
R2 has a free monthly amount for Standard storage.
This repository does not show an R2 bucket.

Container egress to R2 is billed as container egress.
R2 egress to the internet is free.

A container snapshot is not a MongoDB backup.
Archive must export the logical database, write a manifest, and store the objects in R2.
See the plan in the architecture brief.

This spike did not create a bucket.

### Domains

Wildcard DNS for `*.dash.io` is a DNS and certificate task.
The current Workers use exact custom domains.

Cloudflare for SaaS can attach a customer hostname to the Dash zone.
Non-Enterprise plans include 100 custom hostnames.
A hostname counts while it exists, including a pending hostname.

Custom domains are Phase 4 in the plan.
This ADR does not approve that work.

### New paid services

These pieces fit products that the current deploys already need, if the account is on Workers Paid:

- Workers
- Durable Objects
- Containers
- Workflows
- Queues

These pieces are not in the current Wrangler files.
They can need a new subscription or extra usage:

- R2, which needs an R2 subscription
- Cloudflare for SaaS, for customer hostnames
- A larger Atlas cluster, or more Atlas projects
- Cloud Run and Cloud NAT, if the fallback in ADR 0039 becomes necessary
- Stripe, which the repository does not use for Cloud billing yet
- SigNoz, which the repository does not use

The live state of each subscription is unknown from this repository.

## Consequences

- Phase 1 can add a registry, a provider interface, a provision Workflow, and wildcard host routes without a new vendor.
- Phase 1 still needs Cooper to confirm that the current Cloudflare account can add Workflows and Queues.
- Archive work must wait for an R2 decision.
- Atlas Free or Flex is not a safe default for many instances.
- The provision path must create the first owner without public first-admin registration.
- Caller-supplied organization or instance IDs must not grant access.
  The Worker must resolve the hostname to the registry record, then check the caller.
- The Cloud MongoDB database and each instance database must stay separate.
- This spike does not add runtime code.

## Sources

Checked on December 28, 2026.

- https://developers.cloudflare.com/workers/platform/pricing/
- https://developers.cloudflare.com/workflows/
- https://developers.cloudflare.com/workflows/reference/pricing/
- https://developers.cloudflare.com/queues/
- https://developers.cloudflare.com/queues/platform/pricing/
- https://developers.cloudflare.com/r2/get-started/
- https://developers.cloudflare.com/r2/pricing/
- https://developers.cloudflare.com/containers/
- https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/
- https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/plans/
- https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/quotas-and-billing/
- https://www.mongodb.com/docs/atlas/reference/atlas-limits/
- https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/
- https://www.mongodb.com/docs/atlas/reference/flex-limitations/
- https://www.mongodb.com/docs/drivers/node/current/connect/connection-options/connection-pools/
