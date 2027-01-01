# Refresh tools for agents

This guide is vendor-neutral.
Any MCP client can call these tools.
Dash does not call a model.
The user gives the agent the Data Manager prompt.

Connect the agent on the Agents page.
Copy the MCP URL.
Give the URL to the agent.

## Choose a role

Select one role.
Nothing is preselected.
A credential with no role is Data Analyst.

| Role | Can do | Cannot do |
| --- | --- | --- |
| Data Analyst | Read refresh state. Report an issue. | Change a schedule, change settings, or start a refresh. |
| Data Management | Use each Analyst tool. Set a schedule. Change settings. Trigger a refresh. | Skip write scope, editor access, or the creator or manager check. |

A write still needs the `write` scope.
A viewer cannot write.
A settings write needs the dataset creator or a workspace manager.
A denied management call returns `role_forbidden`.

To change a role, issue a new credential.
Revoke a credential on the Agents page.
Revocation takes effect on the next request.

The prompt file is [data-manager-prompt.md](data-manager-prompt.md).
Onboarding steps are in [data-manager-onboarding.md](data-manager-onboarding.md).
The OpenAPI 3.1 document is [refresh-v1.yaml](../openapi/refresh-v1.yaml).

## Result shape

A success result is JSON with `ok` true.
An error result is JSON with `ok` false, a stable `code`, and `message`.
Each call uses the caller workspace.
A missing id and an inaccessible id return the same `not_found` result.

`list_data_sources` on MCP is a core Dash tool.
That MCP call returns a raw array.
The refresh REST list `GET /api/refresh/data-sources` returns `{ok:true, sources}`.

## Read tools

Data Analyst and Data Management can call each read tool.

### list_data_sources

List data sources in this workspace.

MCP input: none.
The registered MCP tool has no input schema and no output schema.

REST: `GET /api/refresh/data-sources`
REST success: `{ok:true, sources}`.

### list_datasets

List datasets that the caller can see in this workspace.

MCP input: none.
Registered input schema: empty object.
Registered success schema: `{ok:true, datasets}`.
Each row has `id`, `workspaceId`, `name`, `autoRefreshOnSourceUpdate`, and `rowCount`.

REST: `GET /api/refresh/datasets`

### list_charts

List widgets in this workspace.

MCP input: none.
Registered input schema: empty object.
Registered success schema: `{ok:true, charts}`.
Each row has `id`, `dashboardId`, `title`, `type`, and `live`.

REST: `GET /api/refresh/charts`

### inspect_schema

Read the schema of one data source.

| Input | Type | Required |
| --- | --- | --- |
| `dataSourceId` | string | yes |

Registered success schema: `{ok:true, schema}`.

REST: `GET /api/refresh/inspect-schema?dataSourceId=`

### get_schema_hash

Return the SHA-256 schema hash for one source or one dataset.
Give `dataSourceId` or `datasetId`.
Do not give both.

| Input | Type | Required |
| --- | --- | --- |
| `dataSourceId` | string | one of the two ids |
| `datasetId` | string | one of the two ids |

Registered success fields: `ok`, `subjectKind`, `subjectId`, `workspaceId`, `schemaHash`, `previousHash`, `sampleBased`, `truncated`, `changed`.

REST: `GET /api/refresh/schema-hash`

### get_dependency_map

List dependency edges in this workspace.

| Input | Type | Required |
| --- | --- | --- |
| `fromKind` | `source`, `dataset`, `chart`, or `dashboard` | no |
| `fromId` | string | no |
| `toKind` | `source`, `dataset`, `chart`, or `dashboard` | no |
| `toId` | string | no |

Registered success schema: `{ok:true, edges}`.

REST: `GET /api/refresh/dependencies`

### validate_dependencies

Check that each edge in this workspace still resolves.

MCP input: none.
Registered input schema: empty object.
Registered success schema: `{ok:true, valid, issues}`.
Each issue has `edge` and `reason`.

REST: `POST /api/refresh/validate-dependencies`

### get_refresh_policies

Return refresh policy for one dataset or for each visible dataset.

| Input | Type | Required |
| --- | --- | --- |
| `datasetId` | string | no |

A missing `auto_refresh_on_source_update` field reads as false.
Registered success schema: `{ok:true, policies}`.
Each policy has `workspaceId`, `datasetId`, `autoRefreshOnSourceUpdate`, `watermarkColumn`, `schemaHash`, `dataHash`, `definitionHash`, `currentSnapshotId`, and `schedule`.
A schedule object has `kind`, `timezone`, `cron`, `enabled`, `groupId`, and `nextRunAt`.

REST: `GET /api/refresh/policies`

### get_refresh_status

Return policy, schedule, and the current job for one dataset.

| Input | Type | Required |
| --- | --- | --- |
| `datasetId` | string | yes |

Registered success schema: `{ok:true}`.
The service also returns `policy`, `schedule`, and `job`.
A schedule object has `timezone`, `cron`, `enabled`, `nextRunAt`, `lastRunAt`, and `lastRefreshAt`.
A job object has `id`, `status`, `trigger`, `kind`, `errorCode`, `errorStage`, and `errorDetail`.

REST: `GET /api/refresh/status?datasetId=`

### get_refresh_history

Return refresh history rows.
One read returns at most 100 rows.

| Input | Type | Required |
| --- | --- | --- |
| `datasetId` | string | no |

Registered success schema: `{ok:true, history}`.
Each history row has `id`, `datasetId`, `jobId`, `status`, `snapshotId`, `rowCount`, `errorStage`, `errorDetail`, and `createdAt`.
A failed row has `rowCount` null and `snapshotId` null.
`errorStage` is the failure stage.
`errorDetail` is a stage and a safe message.
The message has no host, URI, credential, or row value.

REST: `GET /api/refresh/history`

### get_refresh_audit

Return append-only audit rows.

| Input | Type | Required |
| --- | --- | --- |
| `datasetId` | string | no |

Registered success fields: `ok`, `audit`, `page`, `pageSize`, `total`.
Each audit row has `id`, `actorUserId`, `credentialId`, `action`, `targetKind`, `targetId`, `result`, `code`, `detail`, and `createdAt`.
A workspace read returns rows for that workspace.
That read also returns the system boot row for `refresh_execution`.
That system row holds no tenant data.
A concurrent boot write keeps one row.
A read for one dataset does not return the system boot row.
The MCP input schema has only `datasetId`.

REST: `GET /api/refresh/audit`
Optional REST query values are `page` and `pageSize`.
`pageSize` is at most 100.
A call with no page returns the last 100 rows.

### report_refresh_issue

Store an audit row.
Do not start a job.

| Input | Type | Required |
| --- | --- | --- |
| `targetKind` | string | no |
| `targetId` | string | no |
| `message` | string | no |

Registered success schema: `{ok:true, recorded}`.
A success result sets `recorded` to true.

REST: `POST /api/refresh/issues`

## Management tools

Only Data Management can call these tools.
A Data Analyst gets `role_forbidden`.

### update_dataset_refresh_settings

Set the auto refresh flag or the watermark column.

| Input | Type | Required |
| --- | --- | --- |
| `datasetId` | string | yes |
| `autoRefreshOnSourceUpdate` | boolean | no |
| `watermarkColumn` | string or null | no |

Give at least one of the two optional fields.
Registered success schema: `{ok:true, policy}`.
The policy object uses the same fields as `get_refresh_policies`.

REST: `POST /api/refresh/dataset-settings`

### set_refresh_schedule

Store one dataset schedule.
The minimum interval is 15 minutes.
A missing time zone uses UTC.

| Input | Type | Required |
| --- | --- | --- |
| `datasetId` | string | yes |
| `kind` | schedule kind | no |
| `timezone` | IANA name | no |
| `cron` | 5-field cron | no |
| `intervalMinutes` | integer 15 to 1440 | no |
| `hour` | integer | no |
| `minute` | integer | no |
| `weekday` | integer | no |
| `monthDay` | integer | no |
| `enabled` | boolean | no |
| `paused` | boolean | no |
| `groupId` | string | no |

Kinds are `every_n_minutes`, `hourly`, `daily`, `weekly`, `monthly`, `custom`, and `manual`.
A custom cron field accepts `*`, `*/N`, one integer, or a comma list of integers.
`groupId` is a label only.
Registered success schema: `{ok:true, schedule}`.
The schedule object has `datasetId`, `timezone`, `cron`, `kind`, `enabled`, `groupId`, and `nextRunAt`.

REST: `POST /api/refresh/schedule`

### trigger_source_refresh

Queue each dataset on that source with the auto flag on.
The call queues no job while the switch is off.

| Input | Type | Required |
| --- | --- | --- |
| `dataSourceId` | string | yes |

Registered success schema: `{ok:true}`.
The service also returns `queuedDatasetIds` and `skippedDatasetIds`.

REST: `POST /api/refresh/trigger-source`

### trigger_dataset_refresh

Queue a manual dataset refresh.
The auto flag does not block this call.
The call queues no job while the switch is off.

| Input | Type | Required |
| --- | --- | --- |
| `datasetId` | string | yes |

Registered success schema: `{ok:true, queued, jobId}`.
A success result sets `queued` to true.

REST: `POST /api/refresh/trigger-dataset`

## Tick

`POST /api/refresh/tick` scans due schedules in the caller workspace.
The call then drains jobs for that workspace.
The call needs the Data Management role and write scope.
A Data Analyst or a viewer gets `role_forbidden`.

## Error codes

| Code | Next step |
| --- | --- |
| `not_found` | Use an id that this workspace can read. |
| `invalid_request` | Fix the parameters and try again. |
| `schema_failed` | Check the source connection. |
| `forbidden` | Use a writer who is the creator or a workspace manager. |
| `role_forbidden` | Use a Data Management credential. |
| `schedule_invalid` | Fix the schedule fields. |
| `refresh_disabled` | Wait until an operator turns the switch on. |
| `rate_limited` | Wait, then try the trigger again. |
| `schema_drift` | Inspect the source schema before a new refresh. |
| `credential_revoked` | Issue a new credential. |
| `refresh_timeout` | The job passed the lease or lost the lease. Dash retries the job. |
| `refresh_partial` | The refresh did not finish. The last good snapshot stays. |
| `refresh_failed` | Read the history row and the audit row. |
| `unauthenticated` | Send a valid credential. |
| `scan_failed` | Retry the tick after the scan error is gone. |

## Example requests

Map each user request to tool calls.
Read ids from the tool results.
Do not invent an id.

| User request | Tool calls |
| --- | --- |
| What sources can I use? | `list_data_sources` |
| What datasets are in this workspace? | `list_datasets` |
| Show the schema of this warehouse. | `inspect_schema` with the source id |
| Did the source schema change? | `get_schema_hash` with `dataSourceId` |
| What depends on this dataset? | `get_dependency_map` with `fromKind` `dataset` and the dataset id |
| Are the dependency edges still valid? | `validate_dependencies` |
| Is auto refresh on for this dataset? | `get_refresh_policies` with the dataset id |
| What is the refresh state of this dataset? | `get_refresh_status` with the dataset id |
| Show recent refresh failures. | `get_refresh_history` |
| Show agent activity. | `get_refresh_audit` |
| Record that this refresh looks wrong. | `report_refresh_issue` |
| Turn on auto refresh for this dataset. | `update_dataset_refresh_settings` with `autoRefreshOnSourceUpdate` true |
| Refresh this dataset every hour. | `set_refresh_schedule` with `kind` `hourly` |
| Pause the schedule. | `set_refresh_schedule` with `paused` true |
| Refresh this dataset now. | `trigger_dataset_refresh` |
| Refresh datasets that follow this source. | `trigger_source_refresh` |

A trigger only queues a job.
Local and non-demo hosts keep refresh execution off.
The demo host permits refresh execution, and each new organization has its own switch on.
See [ADR 0044](../adr/0044-demo-refresh-execution.md).
A dataset with the auto flag off keeps its current snapshot after a source update.
Manual refresh still works.
The dataset schedule still works.
