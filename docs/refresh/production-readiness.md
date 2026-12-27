# Refresh production readiness

This checklist is for the day that Cooper turns refresh execution on.
Refresh execution stays off until that day.
This phase does not turn the switch on.
This phase does not change production config.
This phase does not spend money.

See [the operating cost assessment](operating-cost-assessment.md) for the cost split.
See [the Definition of Done matrix](dod-test-matrix.md) for the tests.

## Approvals that Cooper must give

Each item needs Cooper.
No other role can approve these items.

1. Turn the refresh switch on.
2. Choose a scheduler, or keep the free tick.
3. Change production config, if a scheduler or a secret is required.
4. Decide the leftover stored data in the last section.

The switch has two parts.
`DASH_REFRESH_EXECUTION` must be `1` or `true`.
The `settings` document `refresh_execution` must have `enabled` true.
Any other value fails closed.

## Rollout steps

Do these steps in order.
Stop if a step fails.

1. Confirm that the demo still has the switch off.
2. Confirm that `GET /api/refresh/page` shows the switch as off.
3. Confirm that a trigger returns `refresh_disabled`.
4. Read [the operating cost assessment](operating-cost-assessment.md).
5. Ask Cooper to approve the switch, the scheduler, and any production config.
6. After that approval, set the environment switch and the database control.
7. Trigger one dataset refresh in a non-demo workspace if Cooper names that workspace.
8. Watch the Refresh page and the audit log.
9. Keep the last good snapshot if a job fails.

This phase does not run steps 6 to 9.

## Monitor the refresh

Use the Refresh page at `/refresh`.
The page shows credentials, sources, datasets, schedules, jobs, schema hashes, dependents, and audit rows.
A viewer and a Data Analyst see a read-only page.

Use `GET /api/refresh/audit` or `get_refresh_audit` for the append-only audit log.
Use `GET /api/refresh/history` or `get_refresh_history` for job results.
Use `GET /api/refresh/status` or `get_refresh_status` for one dataset.

Watch these codes:

- `refresh_disabled`
- `rate_limited`
- `schema_drift`
- `refresh_timeout`
- `refresh_partial`
- `refresh_failed`
- `credential_revoked`
- `role_forbidden`

## Rollback

Turn the switch off.
Set `DASH_REFRESH_EXECUTION` to a value other than `1` or `true`.
Or set `refresh_execution.enabled` to a value other than true.

After the switch is off:

- `claimNextRefreshJob` returns no job. The code is at `packages/web/src/server/refresh/queue.ts:224`.
- `drainRefreshJobs` returns 0. The code is at `packages/web/src/server/refresh/runner.ts:234`.
- A new trigger returns `refresh_disabled`.
- The scan advances a due schedule and enqueues nothing.
- A leased job that sees the switch off does not apply rows.
- That job returns to the queue, or it fails after the attempt cap.
- The code is at `packages/web/src/server/refresh/runner.ts:134`.
- Dataset rows stay in place.
- The last good snapshot stays in place. A failed snapshot write keeps the old pointer. The code is at `packages/web/src/server/refresh/snapshots-data.ts:29`.
- History and audit rows stay in place.

Rollback does not delete a dataset.
Rollback does not delete a snapshot.

## Known limitations and nits from phases 6 to 9

- `groupId` is a label only. Group execution is not in this project.
- There is no cancel tool.
- Jobs, history, and audit rows have no TTL.
- The in-process scan stops when the container sleeps.
- A tick scans only the caller workspace.
- One scan reads at most 100 due rows.
- One workspace, one dataset, and one source have at most one leased job.
- Live charts still query the source.
- The Refresh page does not convert a live chart to a snapshot chart.
- `list_data_sources` on MCP returns a raw array. The refresh REST list returns `{ok, sources}`.
- `report_refresh_issue` stores the caller target id. The reply does not return foreign data.
- A viewer can revoke a credential that the viewer owns. See the token revoke decision in the Definition of Done matrix.
- ADR 0030 listed TTL values for jobs, history, and audit. The current code does not apply those TTL values.
- The OpenAPI document omits some success fields that the tools return.

## Leftover stored data

Leave this data untouched until Cooper decides.

- A source with no stored `workspaceId` still belongs to `personal:` plus the creator id. This phase does not backfill `workspaceId`.
- A dataset document can still hold leftover `refresh` and `audienceRevision` fields from the reverted change. Current code does not read those fields.
- The `refresh_jobs` collection can still exist. Current code uses `refresh_jobs_v2`.
- The `refresh_control` document with id `global` can still exist. Current code uses `settings` document `refresh_execution`.

Do not delete or migrate this data in this phase.

## Readiness blockers

These items block production execution:

1. Cooper has not approved the switch.
2. Cooper has not chosen the free tick or a paid scheduler.
3. Production config stays unchanged until Cooper approves a change.
4. Leftover stored data stays until Cooper decides.

The code is ready for that decision.
The switch stays off.
