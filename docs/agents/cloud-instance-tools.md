# Cloud instance tools for agents

This guide is vendor-neutral.
Any MCP client can call these tools.
Dash does not call a model.

The Cloud instance switch must be on.
The endpoint is `POST /api/cloud/mcp/` on the Dash Cloud site.
Send a Cloud owner session cookie or `Authorization: Bearer <token>`.
Issue a token on the instances page.
The token appears once.

A caller-supplied organization id does not grant access.
A missing instance and an instance of another organization return the same `not_found` result.

## Result shape

A success result is JSON with `ok` true.
An error result is JSON with `ok` false, a stable `code`, and `message`.

## Error codes

| Code | Meaning |
| --- | --- |
| `not_found` | The switch is off, or the instance is not in this organization. |
| `unauthorized` | The request has no owner session and no owner token. |
| `invalid_request` | A required field is missing or not valid. |
| `invalid_name` | The display name is empty. |
| `invalid_slug` | The slug is not valid. |
| `hostname_taken` | The hostname is already reserved. |
| `instance_limit` | The organization is at the live instance limit. |
| `invalid_state` | The instance cannot do this operation in its current state. |
| `confirm_mismatch` | The delete text is not the instance hostname. |
| `unhealthy` | The provider health check failed. |
| `grace_period` | The delete grace period is still open. |
| `backup_failed` | The backup write failed. |
| `integrity_failed` | The backup hash check failed. |
| `restore_failed` | The restore did not write each collection. |
| `operation_failed` | The operation failed. |
| `contact_required` | Self-serve create is closed. Contact the team to get an instance. |

## Tools

### list_cloud_instances

List instances of the caller organization.

MCP input: none.

### get_cloud_instance

Read one instance.

| Param | Meaning |
| --- | --- |
| `instanceId` | Immutable id of an instance in the caller organization. |

### create_cloud_instance

Self-serve create is closed.
The tool returns `contact_required`.
Contact the team to get an instance.

| Param | Meaning |
| --- | --- |
| `displayName` | Display name of the instance. |
| `slug` | Slug under the configured base domain. |

### stop_cloud_instance

Stop or suspend one instance.

| Param | Meaning |
| --- | --- |
| `instanceId` | Immutable id of an instance in the caller organization. |

### resume_cloud_instance

Resume one stopped instance.

| Param | Meaning |
| --- | --- |
| `instanceId` | Immutable id of an instance in the caller organization. |

### delete_cloud_instance

Soft-delete one instance.
The hostname stays reserved.
A released hostname is never reused.

| Param | Meaning |
| --- | --- |
| `instanceId` | Immutable id of an instance in the caller organization. |
| `confirmText` | The instance hostname. The value must match exactly. |

### cancel_delete_cloud_instance

Cancel a delete during the grace period.
After the grace period the tool returns `invalid_state`.

| Param | Meaning |
| --- | --- |
| `instanceId` | Immutable id of an instance in the caller organization. |

### backup_cloud_instance

Export one instance database and store the backup.

| Param | Meaning |
| --- | --- |
| `instanceId` | Immutable id of an instance in the caller organization. |

### restore_cloud_instance

Restore a backup into the same instance or another instance of the organization.
The restore checks integrity before it writes.

| Param | Meaning |
| --- | --- |
| `backupId` | Id of a backup of the caller organization. |
| `targetInstanceId` | Immutable id of the instance that receives the restore. |

### upgrade_cloud_instance

Record a new app version, image, or size and apply it through the provider.
Per-instance image and size selection is beta on Cloudflare.
The provider records the request.

| Param | Meaning |
| --- | --- |
| `instanceId` | Immutable id of an instance in the caller organization. |
| `appVersion` | App version to record. |
| `image` | Image name to record. |
| `size` | Size name: `basic` or `standard-1`. |

### rollback_cloud_instance

Restore the previous app version, image, and size.

| Param | Meaning |
| --- | --- |
| `instanceId` | Immutable id of an instance in the caller organization. |

### list_cloud_audit

List audit rows of the caller organization.

MCP input: none.
