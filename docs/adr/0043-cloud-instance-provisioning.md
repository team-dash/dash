# ADR 0043: Cloud instance registry and provision

## Status

Accepted for the Phase 1 code in this change.
This ADR does not approve a price.
This ADR does not approve new spend.

Date of the Cooper decisions: December 27, 2026.

## Context

[ADR 0038](0038-cloud-compute-provider.md) records Cloudflare Containers as the compute provider.
The current deploy uses one image and one size.
[ADR 0040](0040-cloud-control-plane.md) places the instance registry in MongoDB next to Cloud accounts.
The first visitor of an empty instance can still register as the administrator.
See `packages/web/src/server/services/account-policy.ts`.

Phase 1 must stay usable on the current demo and on a self-hosted install.
The current demo and the self-hosted install must keep the current behavior.
This change adds no Cloudflare Workflows, Queues, R2, DNS, or new domain.

On December 27, 2026, Cooper made two decisions.
Dash Cloud uses Cloudflare only.
Each customer instance uses a hostname under the Dash domain.
Customer custom domains are out of scope.

## Options

1. Add Cloudflare Workflows, Cloudflare for SaaS, and a wildcard DNS route now.
   Those bindings are not in the current Wrangler files.
2. Keep the registry, the Cloudflare provider, and the provision runner in process.
   Resolve only a hostname under the configured base domain.
   Leave the switch off by default.

## Decision

Use option 2.

Dash Cloud uses Cloudflare Containers only.
The in-memory provider exists so that tests can run without Cloudflare.

`DASH_CLOUD_INSTANCES` turns the Cloud instance path on.
The switch is on only when the value is `true`.
The Wrangler files do not set this value.

`DASH_CLOUD_BASE_DOMAIN` is the base domain for instance hosts.
The code does not hard-code that domain.
An instance host is `<slug>.<base domain>`.
The server generates and validates the slug.
A slug uses lowercase letters, digits, and hyphens.
The reserved slugs are `www`, `mcp`, `api`, `demo`, `app`, and `dev`.
A released hostname stays unavailable.
Routing resolves only a host under the base domain to the immutable instance id.
This change has no Cloudflare for SaaS code and no custom-domain code.

The registry lives in the Cloud account database.
The collection is `cloud_instances`.
The hostname ledger is `cloud_hostnames`.
The document id is the immutable instance id.
The server creates that id.
A caller-supplied organization id or instance id does not grant access.

The compute provider interface has `start`, `stop`, `health`, and `wake`.
The Cloudflare Containers provider addresses the application that is already deployed.
It does not change the image, the size, or `max_instances`.

The provision runner stores each step in `cloud_provision_runs`.
A retry resumes the same run.
A failed health check stops the compute and marks the instance failed.
The runner can later target Cloudflare Workflows.
This change does not add that binding.

The Worker maps the Host header to the stored instance id when the switch is on.
An unknown host does not fall through to the `dev` instance.
This change adds no DNS record.

A managed instance sets `DASH_CLOUD_MANAGED` to `true`.
Public first-admin registration then stays closed.
The owner uses a single-use invite.
The store keeps a SHA-256 hash and an expiry.
A self-hosted instance keeps the current first-admin registration.

## Consequences

- The current demo and a self-hosted install keep the current path while the switch is off.
- The site process cannot open a Durable Object.
  Provision records the container name.
  The Worker wakes that name on the next request when the switch is on.
- The current application still has `max_instances` 1.
  A later change must raise that limit before many instances run together.
- Database placement is a name in the registry.
  This change does not create an Atlas user or a new cluster.
- Customers cannot get a fixed outbound IP for allowlists.
  That stays true unless a later check confirms a Cloudflare option.
  Examples of such an option are Workers VPC and dedicated egress.
- Archive and billing stay out of this change.
- Cooper still needs to decide the beta `durable_object` schedule policy and live subscriptions.

## Superseded notes

These earlier notes no longer describe the plan:

- The Cloud Run and Cloud NAT parts of ADR 0038, ADR 0039, ADR 0040, ADR 0042, and `docs/cloud/validation-summary.md`.
- The custom-domain and Cloudflare for SaaS parts of ADR 0040 and `docs/cloud/validation-summary.md`.

## References

- [ADR 0038](0038-cloud-compute-provider.md)
- [ADR 0039](0039-cloud-outbound-networking.md)
- [ADR 0040](0040-cloud-control-plane.md)
- [Cloudflare Containers](https://developers.cloudflare.com/containers/), checked on December 28, 2026
