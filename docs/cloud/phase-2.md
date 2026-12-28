# Dash Cloud Phase 2

This note records what Phase 2 ships and what production still needs.
The Cloud instance switch stays off unless `DASH_CLOUD_INSTANCES` is `true`.
The Wrangler files do not set that switch.

See [ADR 0046](../adr/0046-cloud-instance-operations.md).

## What this change ships

- An owner page at `/account/instances/`.
  A signed-in account that is not the owner cannot open the page.
- More than one instance for one organization, with a configurable limit.
- Create, stop, resume, and soft delete.
- Backup and restore with an integrity check.
- Upgrade and rollback as tracked operations.
- Audit rows and Cloud MCP tools.

## What this change does not do

- It does not add billing, prices, or meters.
- It does not change `max_instances`.
- It does not add a DNS record, a domain, or a Wrangler binding.
- It does not create an R2 bucket or a Cloudflare account.
- It does not turn on per-instance Cloudflare image or size selection.

## Production needs

These items need Cooper before production use:

1. Raise `max_instances` on the app container application.
   The current value is 1.
2. Add a wildcard route for hosts under the base domain.
   Phase 1 routing code is present.
   The current Wrangler route is still `demo.dash.io`.
3. Decide the beta `durable_object` schedule policy.
   Without that policy, each instance keeps the application image and size.
4. Confirm Workers Paid, and confirm R2 if production backups leave MongoDB.
5. Set `DASH_CLOUD_INSTANCES` and `DASH_CLOUD_BASE_DOMAIN` on the site Worker and the app Worker.
   Do not put those values in a Wrangler file in this repository until Cooper asks.
6. Set `CLOUD_REGISTRY_ORIGIN` on the app Worker so routing can read the registry.
7. Run a sweeper if deletes must finish when no owner request arrives.
   This change finalizes an expired delete on the next owner operation.

## Local switches

| Name | Default | Meaning |
| --- | --- | --- |
| `DASH_CLOUD_INSTANCES` | off | Turns the Cloud instance path on only when the value is `true`. |
| `DASH_CLOUD_BASE_DOMAIN` | unset | Base domain for instance hosts. |
| `DASH_CLOUD_MAX_INSTANCES_PER_ORG` | `5` | Live instance limit for one organization. |
| `DASH_CLOUD_DELETE_GRACE_MS` | 7 days | Soft-delete grace period. |
| `DASH_CLOUD_APP_VERSION` | `0.0.0` | App version recorded on a new instance. |
| `DASH_CLOUD_BACKUP_DIR` | unset | Local backup directory. |
| `DASH_CLOUD_R2_ACCOUNT_ID` | unset | R2 account. All four R2 values must be set. |
| `DASH_CLOUD_R2_ACCESS_KEY_ID` | unset | R2 access key. |
| `DASH_CLOUD_R2_SECRET_ACCESS_KEY` | unset | R2 secret. |
| `DASH_CLOUD_R2_BUCKET` | unset | Existing R2 bucket name. |
