# Refresh production readiness

This checklist records the refresh switch, the scheduler, and the leftover stored data.
The demo host turns refresh execution on after the demo deploy.
Local and non-demo hosts keep the switch off.
This note does not change production config for any other host.
This note does not spend money.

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

## Demo rollout steps

Do these steps in order after the demo deploy.
Stop if a step fails.

1. Confirm that `GET /api/refresh/page` shows the switch as on.
2. Confirm that a dataset schedule can queue a job while the container is awake.
3. Watch the Refresh page and the audit log.
4. Keep the last good snapshot if a job fails.
5. Keep per-dataset auto refresh flags as they are unless a person changes one.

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

## Demo switch

See [ADR 0044](../adr/0044-demo-refresh-execution.md).
`wrangler.jsonc` sets `DASH_REFRESH_EXECUTION` to `true` on Worker `dash-development`.
`containerEnv` copies that var only when the value is `1` or `true`.
At boot, the demo host writes the database control only when both gates allow it.
`DEMO_ENVIRONMENT` must be true.
The boot write upserts `settings` document `refresh_execution`.
The boot write stores one audit row with actor `system`.
The first refresh check writes that row when the demo gates hold.
A workspace audit read includes that system row.
A local process and the image default keep the switch off.

## Rollback

Remove `DASH_REFRESH_EXECUTION` from `wrangler.jsonc`, or set it to a value other than `1` or `true`.
Then redeploy the demo Worker.
The environment half then fails closed.
A leftover `settings` document with `enabled` true is harmless while the environment half is off.
You can also set `refresh_execution.enabled` to a value other than true.

After the switch is off:

- `claimNextRefreshJob` returns no job. The code is at `packages/web/src/server/refresh/queue.ts:224`.
- `drainRefreshJobs` returns 0. The code is at `packages/web/src/server/refresh/runner.ts:268`.
- A new trigger returns `refresh_disabled`.
- The scan advances a due schedule and enqueues nothing.
- A leased job that sees the switch off does not apply rows.
- That job returns to the queue, or it fails after the attempt cap.
- The code is at `packages/web/src/server/refresh/runner.ts:149`.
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
- Scheduled refreshes pause after one idle hour on the free path.
- This project adds no wake caller for that idle sleep.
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

These items still apply outside the demo host:

1. A non-demo host needs a separate switch approval.
2. Cooper chose the free tick for the demo.
3. Production config for any other host stays unchanged.
4. Leftover stored data stays until Cooper decides.

The demo switch uses the free tick.
The switch stays off on every host that lacks the demo vars.
