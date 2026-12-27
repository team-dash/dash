# ADR 0037: Refresh page

## Status

Accepted. This change adds the workspace Refresh page.

## Final code

The page reads the caller workspace.
The page does not turn the switch on.
Phase 9 added the isolation sweep and the Definition of Done matrix.

## Context

Phases 3 to 7 store schema hashes, schedules, jobs, and the audit log.
The web UI had no page for that state.
A person needs one workspace view of agents, schedules, jobs, and drift.

## Decision

- The Refresh page lives in the current web UI. It uses the current layout, nav, and components.
- `GET /api/refresh/page` returns one read model for the caller workspace.
- The page lists the caller credentials in that workspace, including revoked and expired rows.
- A session can revoke a credential through `DELETE /api/tokens/$id`.
- The page shows each source and each dataset with schedule, time zone, last refresh, next refresh, job state, and recent error codes.
- The page shows stored schema hashes and dependents from source to dataset to chart to dashboard.
- A dependent appears only when the caller can see that object in this workspace.
- Each dataset shows the toggle `Automatically refresh when source data updates` and the helper text from ADR 0033.
- Agent activity comes from `refresh_audit`. The page reads 20 rows at a time. `auditPageSize` is at most 100.
- Manual refresh, pause, resume, schedule edit, and the auto-refresh toggle call the same REST writes as the MCP tools.
- Those writes need write scope, editor access, the Data Management role, and creator or manager access where the tool already requires it.
- An error keeps `{ok:false, code, message}`. The page shows `code` and `message`.
- The page shows the refresh switch as read-only. It does not turn the switch on.
- While the switch is off, a refresh control stays disabled and a trigger returns `refresh_disabled`.
- A viewer and a Data Analyst see a read-only page.
- The page reads stored `schema_snapshots`. It does not call a live schema inspect.

## Consequences

- `GET /api/refresh/audit` accepts optional `page` and `pageSize`.
- A call with no page still returns the last 100 audit rows.
- This change adds no new UI library, no credential issue form, and no production config change.
