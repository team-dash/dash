# Refresh job tools

The full agent guide is [refresh-tools.md](refresh-tools.md).
Dash runs refresh jobs behind the default-off switch.
MCP and REST call one service layer.
Each call uses the caller workspace.

The OpenAPI 3.1 document is [refresh-v1.yaml](../openapi/refresh-v1.yaml).

A success result is JSON with `ok` true.
An error result is JSON with `ok` false, a stable `code`, and `message`.

## Switch

While the switch is off, Dash enqueues no job.

| Path | Result while the switch is off |
| --- | --- |
| `trigger_dataset_refresh` | `{ok:false, code:"refresh_disabled"}` |
| `trigger_source_refresh` | `{ok:false, code:"refresh_disabled"}` |
| `onSourceDataChange` | No-op. The call queues no dataset. |
| Schedule scan | The scan advances the due row and enqueues nothing. |

## Jobs

A job key uses the workspace, the target, the trigger, and the slot.
A repeated slot returns the active job.
A second manual trigger returns the active manual job for that dataset.
One workspace, one dataset, and one source have at most one leased job.
A claim takes a 5 minute lease.
The runner extends the lease every 30 seconds.
A stale lease returns to the queue.
A worker that lost the lease does not apply rows.
A failed attempt retries with backoff and jitter.
After 8 attempts the job is `failed`.
A schema hash mismatch stops the job with `schema_drift`.
The last good snapshot stays in place.

## get_refresh_audit

Return append-only audit rows for this workspace.
Data Analyst can read this tool.
The tool does not start a job.

| Param | Meaning |
| --- | --- |
| `datasetId` | Optional. Limit rows to this dataset id. |

REST: `GET /api/refresh/audit`

Optional query values `page` and `pageSize` paginate the REST list.
A call with no page still returns the last 100 rows.

## Refresh page

`GET /api/refresh/page` returns the workspace Refresh page model.
The call uses the caller workspace.
Optional query values `auditPage` and `auditPageSize` paginate the audit rows.
`auditPageSize` is at most 100.
The model omits a dependent that the caller cannot see.
The page shows the refresh switch as read-only.
See [ADR 0037](../adr/0037-refresh-page.md).

## Errors

| Code | Meaning |
| --- | --- |
| `not_found` | Use an id that this workspace can read. |
| `refresh_disabled` | Wait until an operator turns the switch on. |
| `rate_limited` | Wait, then try the trigger again. |
| `schema_drift` | Inspect the source schema before a new refresh. |
| `credential_revoked` | Issue a new credential. |
| `refresh_timeout` | The job passed the lease time or lost the lease. Dash retries the job. |
| `refresh_partial` | The refresh did not finish. The last good snapshot stays. |
| `role_forbidden` | Use a caller with the Data Management role. |
