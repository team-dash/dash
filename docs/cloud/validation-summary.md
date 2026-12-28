# Dash Cloud architecture validation summary

This note records the validation spike for the Dash Cloud multi-instance plan.
The spike changes documents only.
It does not change runtime code.
It does not create an account, a service, or a deploy.

Date of the repository check: December 28, 2026.
Date of the official document check: December 28, 2026.
Repository revision: `main` at the start of this spike.

The ADRs are:

- [ADR 0038](../adr/0038-cloud-compute-provider.md): compute for each instance
- [ADR 0039](../adr/0039-cloud-outbound-networking.md): outbound network
- [ADR 0040](../adr/0040-cloud-control-plane.md): control plane
- [ADR 0041](../adr/0041-cloud-mcp-gateway.md): ChatGPT plugin and MCP gateway
- [ADR 0042](../adr/0042-cloud-cold-start-and-cost.md): cold start and cost estimates

No price in the plan is approved.
No estimate in ADR 0042 is a measurement.

## Later decision

On December 27, 2026, Cooper decided that Dash Cloud uses Cloudflare only.
The Cloud Run and Cloud NAT rows below are superseded.
Cooper also decided that each instance uses a hostname under the Dash domain.
The custom-domain and Cloudflare for SaaS row below is superseded.
See [ADR 0043](../adr/0043-cloud-instance-provisioning.md).
Customers cannot get a fixed outbound IP for allowlists unless a later check confirms a Cloudflare option.

## Result values

- Confirmed: the plan claim matches the repository or the official document.
- Changed: the plan claim is not accurate for the current repository or the current official document.
- Unknown: the spike cannot confirm the claim without a live test, a dashboard read, or a later measurement.
- Superseded: a later Cooper decision replaces the claim.

## Plan assumptions

| Assumption | Result | Evidence |
| --- | --- | --- |
| Cloudflare can be the first control plane, router, and container provider. | Confirmed | The repository already deploys Workers and Containers. See `wrangler.jsonc` and [ADR 0006](../adr/0006-dev-workers-container.md). Containers are GA. See [ADR 0038](../adr/0038-cloud-compute-provider.md). |
| Cloud Run can stay as a fallback behind a provider interface. | Superseded | Cooper decided on December 27, 2026 that Dash Cloud uses Cloudflare only. See [ADR 0043](../adr/0043-cloud-instance-provisioning.md). |
| MongoDB can store persistent app data. | Confirmed | [ADR 0007](../adr/0007-mongodb-app-state.md) stores app state in the database named by `MONGODB_URI`. |
| The live app database is MongoDB Atlas. | Unknown | The repository requires MongoDB. It does not name the live cluster vendor. |
| One organization can own more than one isolated instance. | Changed | [ADR 0019](../adr/0019-dash-cloud-plans-and-prices.md) says that each Cloud organization has one container. Cloud provision does not exist. The account page shows the organization only. See [ADR 0012](../adr/0012-dash-cloud-accounts.md). |
| The current Cloudflare deploy already matches the multi-instance compute model. | Changed | `max_instances` is 1. The instance name is `dev`. The image and size are application-wide. See `wrangler.jsonc` and `packages/container-worker/src/index.ts`. |
| Per-instance image and size selection is beta. | Confirmed | The `durable_object` schedule policy is public beta. That policy selects image and size at start. See [ADR 0038](../adr/0038-cloud-compute-provider.md). |
| Cloudflare Containers are still beta as a product. | Changed | Containers became GA on April 13, 2026. The per-instance schedule policy is the beta part. |
| The current deploy uses the current Cloudflare container API. | Changed | The deploy uses the deprecated `default` policy and the deprecated `Container` class. See [ADR 0038](../adr/0038-cloud-compute-provider.md). |
| Named container identity and wake on demand exist. | Confirmed | The Worker uses `getContainer(..., "dev")`. A request starts the container. Sleep follows `sleepAfter`. |
| Free and Pro containers sleep after 15 minutes. | Changed | ADR 0019 states 15 minutes. The demo Worker sets `sleepAfter` to `"1h"`. Cloud provision does not exist. |
| Container disk can hold durable app state. | Changed | Disk is empty after sleep or rollout. App state is in MongoDB. See [ADR 0007](../adr/0007-mongodb-app-state.md). |
| Container snapshots alone are not a database backup. | Confirmed | A snapshot stores container files. Dash app state is in MongoDB. Archive must export the database. |
| Regional placement can pin each instance to one city. | Changed | The `durable_object` policy uses Durable Object jurisdiction, not an application region list. The current Wrangler files set no region. After sleep, the next start can use a different location. |
| Live account quotas are known. | Unknown | This spike did not read the Cloudflare dashboard. Official pages list default limits only. |
| Container TCP egress to MongoDB Atlas works. | Unknown | The demo design requires `MONGODB_URI` in the container. This spike did not open a live connection. Official documents allow non-HTTP egress when internet access is on. |
| Container TCP egress to PostgreSQL works. | Unknown | The PostgreSQL adapter uses TCP. This spike did not open a live connection. |
| Container TCP egress to Snowflake works. | Changed | `@dash/adapter-snowflake` uses HTTPS to `*.snowflakecomputing.com`. Dash does not open a Snowflake TCP session. Live HTTPS from a new Cloud instance is still untested. |
| Worker HTTP egress controls apply to container database traffic. | Changed | The plan says not to assume this. Database clients run in the Node container. Worker `fetch()` rules do not control that traffic. See [ADR 0039](../adr/0039-cloud-outbound-networking.md). |
| Cloudflare Containers provide a static outbound address. | Changed | Official Containers pages do not publish a static container egress address. |
| Cloudflare One dedicated egress addresses apply to Container database traffic. | Unknown | Those addresses are a Zero Trust Enterprise add-on for Gateway traffic. The pages do not say that Container egress uses them. |
| Workers VPC gives a container a private TCP path to Atlas or PostgreSQL. | Unknown | Workers VPC is beta and documents Worker `fetch()` and `connect()`. The Containers pages do not document that container path. |
| Cloud Run with VPC and Cloud NAT can provide a static outbound address. | Superseded | Cooper decided on December 27, 2026 that Dash Cloud uses Cloudflare only. Cloud NAT is not a Dash path. |
| A customer can allowlist one stable Dash address today. | Changed | Dash cannot publish that address from the Containers documents. A customer cannot get a fixed outbound IP unless a later check confirms a Cloudflare option. |
| Workers can route each hostname to one instance. | Confirmed | A Worker already receives `demo.dash.io` and forwards to one container. Multi-instance hostname lookup is not in the code yet. |
| Durable Objects can coordinate each instance. | Confirmed | Each current container already has a Durable Object. |
| Workflows and Queues are available on Workers Free and Workers Paid. | Confirmed | Official pages list both plans. The repository does not use them yet. Live account state is unknown. Included amounts are not a budget. |
| The repository already uses R2. | Changed | Wrangler files have no R2 bucket. R2 needs a subscription. Live subscription state is unknown. |
| One Atlas logical database for each instance is valid. | Confirmed | The current app already uses one database named in `MONGODB_URI`, with `readWrite` on that database. |
| A Free or Flex Atlas cluster can hold many Cloud instances. | Changed | A Free or Flex cluster allows 100 databases and 500 collections in total. One Dash instance creates 22 collections. See [ADR 0040](../adr/0040-cloud-control-plane.md). |
| Atlas connection limits can bound instance count on one cluster. | Confirmed | The Node driver default pool size is 100. Dash does not set `maxPoolSize` on the app-state client. The Atlas example uses 1,500 connections for each M10 node. The 15-instance figure in ADR 0040 is an estimate. |
| Atlas database-user limits can bound scoped credentials. | Confirmed | An Atlas project allows 500 database users. |
| Wildcard `*.dash.io` host routes already exist. | Changed | Current routes are `demo.dash.io` and `dev.dash.io`. |
| Cloudflare for SaaS can attach a customer hostname. | Superseded | Cooper decided on December 27, 2026 that each instance uses a hostname under the Dash domain. Customer custom domains are out of scope. |
| Public first-admin registration is already off for Cloud. | Changed | The first user of an empty instance can still register. See `packages/web/src/server/services/account-policy.ts`. |
| One ChatGPT plugin can use `https://mcp.dash.io/mcp`. | Confirmed | A public plugin can use one fixed HTTPS MCP URL. The host does not exist in this repository yet. |
| The Apps SDK name is still the current OpenAI document name. | Changed | `https://developers.openai.com/apps-sdk/` opens the plugin documents on December 28, 2026. |
| ChatGPT requires OAuth for a protected MCP plugin. | Confirmed | The plugin authentication page requires OAuth 2.1 and MCP discovery. A public submission cannot use an API key. |
| Dash already has MCP OAuth on an instance. | Confirmed | [ADR 0014](../adr/0014-mcp-oauth.md) adds discovery, dynamic client registration, and PKCE. CIMD and RFC 7009 revoke are absent. |
| ChatGPT supports more than one connected account on one plugin. | Confirmed | The authentication page documents multi-account connections and a profile tool. A live Dash test is still necessary. |
| ChatGPT can call more than one connected account in one user request. | Confirmed | The docs say that the model can select the relevant account or accounts. The gateway must still authorize each call. |
| Plugin templates are available to every publisher. | Changed | OpenAI supports plugin templates only for trusted developers with an established relationship. Dash eligibility is unknown. |
| Plugin templates are a launch dependency. | Changed | The plan says not to depend on templates. The official eligibility rule supports that choice. |
| The 1–3 second cold-start figure is a Dash measurement. | Changed | Cloudflare publishes that range as a provider note. This spike did not measure Dash. See [ADR 0042](../adr/0042-cloud-cold-start-and-cost.md). |
| A sub-30-second provision target is measured. | Unknown | Provision does not exist. The plan marks the target as proposed. |
| Illustrative plan prices in the architecture brief are approved. | Changed | The brief says that those prices are not approved. ADR 0019 already records the accepted website prices. This spike does not change those prices. |
| Current Cloudflare container list prices match ADR 0019. | Confirmed | The rates on December 28, 2026 match the rates in ADR 0019. Included monthly amounts also appear on the current price page. |
| Dash Cloud billing already meters compute hours. | Changed | ADR 0019 says that Dash Cloud has no billing yet. |

## Items that need Cooper's decision

- Approve or refuse production use of the beta `durable_object` schedule policy.
- Cloud Run and Cloud NAT spend is superseded. Dash Cloud uses Cloudflare only.
- Customer custom domains and Cloudflare for SaaS are superseded.
- Confirm whether the current Cloudflare account already has Workers Paid, R2, Workflows, and Queues.
- Approve or refuse a dedicated Atlas cluster for Cloud instances.
- Approve or refuse a public ChatGPT plugin submission and the `mcp.dash.io` host.
- Keep plugin templates out of launch unless OpenAI grants eligibility.
- Keep all architecture-brief prices unapproved.
  Do not treat ADR 0042 estimates as a bill.

## Work that this spike did not do

- No live TCP or HTTPS connection test from a new container.
- No cold-start measurement.
- No Cloudflare or Atlas dashboard read.
- No runtime change.
- No change to refresh documents or leftover stored data.
