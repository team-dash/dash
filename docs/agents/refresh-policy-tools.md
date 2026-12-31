# Refresh policy tools

The full agent guide is [refresh-tools.md](refresh-tools.md).
Dash exposes two policy tools over MCP and REST.
MCP and REST call one service layer.
Each call uses the caller workspace.
A missing id and an inaccessible id return the same `not_found` result.

The OpenAPI 3.1 document is [refresh-v1.yaml](../openapi/refresh-v1.yaml).

A success result is JSON with `ok` true.
An error result is JSON with `ok` false, a stable `code`, and `message`.

The Data Manager prompt is version 2 in [data-manager-prompt.md](data-manager-prompt.md).
Onboarding is in [data-manager-onboarding.md](data-manager-onboarding.md).
These tools do not start a refresh.
These tools do not add a scheduler.
Local and non-demo hosts keep refresh execution off.
The demo host permits refresh execution, and each new organization has its own switch on.
See [ADR 0044](../adr/0044-demo-refresh-execution.md).
Job tools are in [refresh job tools](refresh-job-tools.md).

## get_refresh_policies

Return refresh policy for one dataset or for each dataset that the caller can see.

A missing `auto_refresh_on_source_update` field reads as false.

| Param | Meaning |
| --- | --- |
| `datasetId` | Optional. Id of a dataset the caller can see. |

REST: `GET /api/refresh/policies`

## update_dataset_refresh_settings

Set `autoRefreshOnSourceUpdate` and optionally `watermarkColumn` for one dataset.

The caller needs the `write` scope.
The caller must be the dataset creator or a workspace manager.
A later role gate can refuse a caller who does not have the Data Management role.

| Param | Meaning |
| --- | --- |
| `datasetId` | Id of a dataset in this workspace. |
| `autoRefreshOnSourceUpdate` | Optional boolean. |
| `watermarkColumn` | Optional text or null. |

REST: `POST /api/refresh/dataset-settings`

## set_refresh_schedule

Store one dataset schedule.
A custom cron field accepts `*`, `*/N`, one integer, or a comma list of integers.
A range, a name, or an empty list item is `schedule_invalid`.
The minimum interval is 15 minutes.

REST: `POST /api/refresh/schedule`

## Tick

`POST /api/refresh/tick` scans due schedules in the caller workspace.
The call needs the Data Management role and write scope.
A Data Analyst or a viewer gets `role_forbidden`.

## Errors

| Code | Meaning |
| --- | --- |
| `not_found` | Use an id that this workspace can read. |
| `invalid_request` | Fix the parameters and try again. |
| `forbidden` | Use a writer who is the creator or a workspace manager. |
| `role_forbidden` | Use a caller with the Data Management role. |
