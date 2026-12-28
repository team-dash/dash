# ADR 0039: Outbound network for Dash Cloud compute

## Status

Proposed. This ADR does not approve a price. This ADR does not approve new spend.
Cooper must approve each item that needs new spend.

Date of the official document check: December 28, 2026.

## Context

A Dash container must reach three kinds of database:

- MongoDB Atlas, for Dash app state.
- PostgreSQL, as a customer data source.
- Snowflake, as a customer data source.

The architecture plan says to validate TCP egress and static allowlist addresses.
The plan says not to assume that Worker HTTP egress controls apply to container database traffic.

This spike did not open a live TCP connection.
This spike did not deploy a test container.
The findings below come from the repository and from official documents.

## Later decision

On December 27, 2026, Cooper decided that Dash Cloud uses Cloudflare only.
The Cloud Run and Cloud NAT parts of this ADR are superseded.
See [ADR 0043](0043-cloud-instance-provisioning.md).
Customers cannot get a fixed outbound IP for allowlists unless a later check confirms a Cloudflare option.
Examples of such an option are Workers VPC and dedicated egress.

[ADR 0006](0006-dev-workers-container.md) says that outbound network stays on so that warehouses can accept queries.
The current `DashContainer` class does not set `enableInternet`.
The migration guide says that the `Container` class allows internet access by default.

## Options

1. Keep public egress from Cloudflare Containers.
   Customers open their allowlists to the source addresses that Cloudflare uses.
2. Use Cloudflare One dedicated egress addresses.
3. Use Workers VPC or a private tunnel from the container.
4. Use Cloud Run with Direct VPC egress and Cloud NAT.
   Customers add the reserved NAT address to their allowlists.
5. Ask each customer to allow a wide public range, or `0.0.0.0/0`, with TLS and database credentials.

## Decision

Proposed:

- Treat public TCP and HTTPS egress from a Cloudflare container as the first path.
- Do not treat Worker `fetch()` controls as the control for container database traffic.
- Do not promise a static outbound address on Cloudflare Containers.
- Keep Cloud Run with VPC and Cloud NAT as the fallback when a customer requires a static allowlist address or a private path.
- Put the choice of public egress or static egress behind the provider interface.

Needs Cooper's approval:

- A Cloudflare One Enterprise add-on for dedicated egress addresses.
- Workers VPC, a Cloudflare Tunnel, or any other private connector.
  Workers VPC is beta.
  The Workers VPC page says that the product is free on all Workers plans while it is beta.
  That free state is not a Dash decision.
- A Google Cloud project, Cloud NAT, reserved addresses, or any Cloud Run network spend.
- A customer contract that requires Dash to publish a static allowlist address before that fallback exists.

## Findings

### Container egress to MongoDB, PostgreSQL, and Snowflake

MongoDB Atlas uses the MongoDB wire protocol on TCP.
The Node driver opens TCP sockets to the cluster hosts.
`packages/web` uses the `mongodb` driver.
`@dash/adapter-mongodb` also uses that driver.

PostgreSQL uses TCP.
`@dash/adapter-postgres` opens a `pg` pool.
The default pool size in that adapter is 5.

Snowflake in this repository does not use a TCP warehouse driver.
`@dash/adapter-snowflake` sends HTTPS requests to Snowflake hosts.
The adapter README states that the adapter talks over HTTPS and does not use `snowflake-sdk`.
The adapter accepts `*.snowflakecomputing.com`, `*.snowflakecomputing.cn`, and `*.snowflakecomputing.mil`.

This finding changes the plan.
Snowflake traffic from Dash is HTTPS.
It is not container TCP egress.

The official Containers documents say that a container with internet access can open outbound connections.
HTTP intercepts cover HTTP and HTTPS only.
Other ports, including database ports, leave the container when internet access is on.
When `enableInternet` is `false`, non-HTTP traffic is denied.

The current demo already depends on outbound access from the container to MongoDB.
This spike did not capture a live packet from `demo.dash.io`.
Live proof that a new Cloud instance can open TCP to Atlas, PostgreSQL, and HTTPS to Snowflake remains a later test.
That test needs an approved environment.
It does not belong in this docs spike.

### Worker egress is not container egress

Workers can open TCP sockets with `connect()`.
The Workers TCP page says that those sockets use a prefix that is not on the Cloudflare IP range list.

A Dash warehouse query does not use Worker `connect()`.
The Node process in the container opens the database connection.
Container outbound rules apply to that traffic.
Worker HTTP egress rules do not apply to that traffic.

The plan is correct on this point.

### Static outbound addresses on Cloudflare

The Containers documents do not publish a static egress address for a container.
The Containers documents do not publish a container egress CIDR list.

Cloudflare One dedicated egress addresses exist.
They are an add-on to Zero Trust Enterprise plans.
They apply to traffic that Gateway proxies.
The official dedicated-egress page does not say that Container egress uses those addresses.

This spike cannot confirm that a Dash container can send database traffic through dedicated egress addresses.
That path is unknown.

Workers VPC is public beta.
It lets a Worker reach a private service through `fetch()` or `connect()`.
The Containers outbound page describes HTTP intercepts to Worker bindings.
It does not describe a container TCP path through Workers VPC to Atlas or PostgreSQL.
A private container path on Cloudflare is unknown.

### Static outbound addresses on Cloud Run

By default, Cloud Run uses a regional pool of shared dynamic addresses.
Google says not to rely on that pool for an allowlist.

Cloud Run can send all egress through a VPC network.
Cloud NAT on that network can use a reserved static address.
Direct VPC egress or a Serverless VPC Access connector can attach the service to the VPC.

This is the documented static-address path for the fallback provider.
It needs a Google Cloud project and network resources.
That work is new spend.

### Private connectivity

Atlas private endpoints and VPC peering need a dedicated cluster.
Free clusters do not support private endpoints or peering.

Cloud Run can reach a Google VPC through Direct VPC egress.
Atlas on Google Cloud can use private endpoints or peering from that VPC.
This path is a Google-to-Atlas private path.
It is not a Cloudflare container path.

Snowflake can allow AWS PrivateLink, Azure Private Link, or Google Cloud Private Service Connect identifiers in a network policy.
See the Snowflake network rules page.
This repository has no Snowflake private-connect setup.

A Cloudflare container has no documented private path to Atlas, Cloud SQL, or Snowflake in the pages that this spike checked.

### Customer allowlists

For a public connection, Atlas accepts a client only when the source address is on the project IP access list.
The list can have 200 entries.
A cluster with `0.0.0.0/0` on the list can enable the Atlas Network Protection Layer.
An add or a remove of `0.0.0.0/0` can cause a rolling restart.
Private endpoints and peering are separate paths.
Those paths need a dedicated cluster.

Cloud SQL for PostgreSQL uses authorized networks for a public address.
The client address must be on that list.

Snowflake can allow IPv4 addresses in a network policy.
A network policy is optional.
The default Snowflake rule allows any address.

Without a static Dash egress address, a customer has three choices:

- Allow a wide public range.
- Allow `0.0.0.0/0` and rely on TLS and credentials.
- Use a private path that Dash does not yet document for Cloudflare containers.

A customer who requires a short static allowlist cannot use Cloudflare Containers on the evidence in this spike.
That customer needs the Cloud Run fallback, or a later Cloudflare path that official documents describe.

Dash Cloud app state uses Atlas.
The operator of Dash Cloud controls that Atlas access list.
The operator can allow the current Cloudflare source addresses for the Dash Cloud cluster.
The operator still cannot publish one stable address from the Containers documents.

Customer data sources are different.
The customer controls those allowlists.
Dash must tell the customer which source addresses to add.
This spike cannot name those addresses from official Containers documents.

## Consequences

- Phase 1 can keep public egress for provision tests against an Atlas cluster that the operator controls.
- Phase 1 must not promise a static allowlist address.
- A later network test must open real connections from a Cloudflare container to Atlas, PostgreSQL, and Snowflake.
  That test is outside this spike.
- If a design partner requires a static address, Cooper must approve Cloud Run spend or a Cloudflare Enterprise egress path.
- Snowflake allowlists, when a customer uses them, apply to HTTPS source addresses.
  They do not apply to a Snowflake TCP driver, because Dash does not use that driver.
- Do not copy Worker IP lists into a customer allowlist guide.
  Those lists do not describe container egress.

## Sources

Checked on December 28, 2026.

- https://developers.cloudflare.com/containers/configuration/outbound-traffic/
- https://developers.cloudflare.com/containers/guides/migrate-to-durable-object-container-api/
- https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/
- https://developers.cloudflare.com/cloudflare-one/traffic-controls/egress-policies/dedicated-egress-ips/
- https://developers.cloudflare.com/workers-vpc/
- https://docs.cloud.google.com/run/docs/configuring/static-outbound-ip
- https://cloud.google.com/run/docs/securing/private-networking
- https://www.mongodb.com/docs/atlas/security/ip-access-list/
- https://www.mongodb.com/docs/atlas/security-private-endpoint/
- https://www.mongodb.com/docs/atlas/security-vpc-peering/
- https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/
- https://docs.cloud.google.com/sql/docs/postgres/authorize-networks
- https://docs.snowflake.com/en/user-guide/network-policies
- https://docs.snowflake.com/en/user-guide/network-rules
