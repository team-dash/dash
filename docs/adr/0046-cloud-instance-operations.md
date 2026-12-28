# ADR 0046: Cloud instance operations

## Status

Accepted for the Phase 2 code in this change.
This ADR does not approve a price.
This ADR does not approve new spend.

## Context

[ADR 0043](0043-cloud-instance-provisioning.md) adds the instance registry, the Cloudflare Containers provider, provision, and hostname routing.
The switch `DASH_CLOUD_INSTANCES` stays off by default.
Each instance host is a slug under `DASH_CLOUD_BASE_DOMAIN`.
Dash Cloud uses Cloudflare Containers only.
Customer custom domains, Cloudflare for SaaS, and Cloud Run stay out of scope.

Phase 1 stores one or more instance records.
It does not give the owner a management page.
It does not enforce a per-organization limit.
It does not add backup, upgrade, or agent tools.

The current deploy still has `max_instances` 1.
This change does not raise that limit.
This change does not add a Wrangler binding, a bucket, a DNS record, or a domain.

## Options

1. Add Cloudflare Workflows, Queues, and R2 before the owner can manage instances.
2. Keep lifecycle, backup, and upgrade in the Cloud API.
   Use a storage interface.
   Keep R2 off unless the operator sets each R2 value.

## Decision

Use option 2.

The owner opens `/account/instances/` when the switch is on.
A signed-in account that is not the owner gets no page.
The page lists name, subdomain, status, version, size, created time, and last-active time.
The owner can open an active instance at `https://<hostname>`.

One organization can own more than one instance.
`DASH_CLOUD_MAX_INSTANCES_PER_ORG` sets the live limit.
The default limit is 5.
A deleted instance does not count.
A hostname that Dash released stays unavailable.

Lifecycle operations are create, stop, resume, and delete.
Stop and suspend are the same operation.
Delete is a soft delete.
The caller must type the instance hostname.
`DASH_CLOUD_DELETE_GRACE_MS` sets the grace period.
The default grace period is 7 days.
During the grace period the owner can cancel the delete.
After the grace period a cancel is refused.
Dash then claims the finalize, drops the instance database, marks the instance deleted, and releases the hostname.
A second finalize does not release the organization slot again.
The hostname ledger still blocks reuse.

Backup writes an instance database export through a storage interface.
The default store is MongoDB in the Cloud account database.
`DASH_CLOUD_BACKUP_DIR` selects a local directory.
The R2 adapter stays off unless `DASH_CLOUD_R2_ACCOUNT_ID`, `DASH_CLOUD_R2_ACCESS_KEY_ID`, `DASH_CLOUD_R2_SECRET_ACCESS_KEY`, and `DASH_CLOUD_R2_BUCKET` are all set.
This change does not create a bucket or an account.
Restore writes into the same instance or into another instance of the same organization.
Restore checks the manifest hashes before and after the write.

Each instance records `appVersion`, `image`, and `size`.
Upgrade and rollback are tracked operations.
Both operations call the provider interface.
Per-instance image and size selection is beta on Cloudflare.
The Cloudflare provider records the request and restarts the deployed application.
It does not change the deployed image, the deployed size, or `max_instances`.

Each operation writes an audit row in `cloud_audit`.
The Cloud MCP endpoint is `POST /api/cloud/mcp/`.
An owner session or a Cloud owner token can call it.
Each tool has an input schema.
A failure is JSON with `ok` false, a stable `code`, and `message`.

The Worker resolve path updates `lastActiveAt` for an active instance.

## Consequences

- The current demo and a self-hosted install keep the current path while the switch is off.
- Production still needs a higher `max_instances` value before many containers run together.
- Production still needs Cooper to approve the beta `durable_object` schedule policy before Dash can apply a size or image to one Cloudflare instance.
- Production backup on R2 needs an R2 subscription and a bucket that Cooper approves.
- Production agent access needs the owner to issue a Cloud token.
- Billing stays out of this change.
- A later change can move long work to Workflows after Cooper confirms that product.

## References

- [ADR 0038](0038-cloud-compute-provider.md)
- [ADR 0040](0040-cloud-control-plane.md)
- [ADR 0043](0043-cloud-instance-provisioning.md)
