# Refresh Definition of Done test matrix

This matrix maps each item in the refresh Definition of Done to the test that proves it.
Phase 9 adds the tests that the earlier phases did not cover.

## Definition of Done

| Item | Test file | Test name |
| --- | --- | --- |
| Connect an agent | `packages/web/src/server/refresh/dod.test.ts` | connects an agent credential and reads the caller workspace |
| Discover the authorized ecosystem | `packages/web/src/server/refresh/dod.test.ts` | lists only the caller workspace sources, datasets, and charts |
| Schema hashes generated, stored, and compared | `packages/web/src/server/refresh/dod.test.ts` | stores a schema hash and compares the next read |
| Schema hash helpers | `packages/web/src/server/refresh/hash.test.ts` | is the same when tables and columns arrive in a different order |
| Dependencies mapped | `packages/web/src/server/refresh/tools.test.ts` | records dataset edges and rebuilds without deleting |
| Schedules configured via tools | `packages/web/src/server/refresh/schedule.test.ts` | stores a schedule, rejects a short interval, and hides a foreign dataset |
| Schedules persisted and executed | `packages/web/src/server/refresh/dod.test.ts` | queues only the due dataset when two schedules differ |
| Toggle in create and edit | `packages/web/src/server/refresh/dod.test.ts` | stores the toggle off on create and changes it on edit |
| Toggle off stays unchanged | `packages/web/src/server/refresh/dod.test.ts` | leaves a toggle-off dataset unchanged after enqueue, claim, and execute with the switch on |
| Independent dataset schedules | `packages/web/src/server/refresh/dod.test.ts` | queues only the due dataset when two schedules differ |
| Manual refresh still works | `packages/web/src/server/refresh/policies.test.ts` | queues a manual refresh when the toggle is off |
| The agent cannot bypass restrictions | `packages/web/src/server/refresh/security.test.ts` | refuses a Data Analyst on each management tool and REST write |
| Monitoring of activity and failures | `packages/web/src/server/refresh/jobs.test.ts` | lets Data Analyst read audit rows and hides another workspace |
| Monitoring of a failed job | `packages/web/src/server/refresh/dod.test.ts` | records a failed refresh in history |
| Zero platform-funded inference | `packages/web/src/server/refresh/dod.test.ts` | has no model SDK import on the refresh path |
| Existing functionality intact | `packages/web/src/server/services/datasets.test.ts` | stores the rows, the schema, and the provenance |
| Client import guard | `packages/web/src/client-imports.test.ts` | keeps adapter packages and Node.js modules out of the browser |

The toggle-off test turns the execution switch on in the test.
It calls `onSourceDataChange`, then claim, then execute.
The dataset rows stay the same.
The test enqueues no job.

## Isolation sweep

Each refresh REST route and each refresh MCP tool has a cross-workspace test.
Workspace A uses a credential or a session against workspace B ids.
The result is `not_found` or `forbidden`.
The body does not contain a workspace B name or id.

| Sweep | Test file | Test name |
| --- | --- | --- |
| Each refresh REST route | `packages/web/src/server/refresh/security.test.ts` | hides another workspace on each refresh REST route |
| Each refresh MCP tool | `packages/web/src/server/refresh/security.test.ts` | hides another workspace on each refresh MCP tool |
| Data Analyst on each management tool | `packages/web/src/server/refresh/security.test.ts` | refuses a Data Analyst on each management tool and REST write |
| Viewer on each write route | `packages/web/src/server/refresh/security.test.ts` | refuses a viewer on each write route |
| Revoked and expired credentials | `packages/web/src/server/refresh/security.test.ts` | stops a revoked credential and an expired credential |
| Crafted ids | `packages/web/src/server/refresh/security.test.ts` | returns not_found for crafted ids and does not leak a name |
| Session that names another workspace | `packages/web/src/server/refresh/security.test.ts` | refuses a session that names a workspace the caller does not belong to |
| Organization dataset from another workspace | `packages/web/src/server/refresh/security.test.ts` | hides an organization dataset from another workspace on the refresh list and schema hash |

The refresh REST routes in the sweep are:

- `GET /api/refresh/page`
- `GET /api/refresh/audit`
- `GET /api/refresh/charts`
- `GET /api/refresh/data-sources`
- `GET /api/refresh/datasets`
- `GET /api/refresh/dependencies`
- `GET /api/refresh/history`
- `GET /api/refresh/inspect-schema`
- `GET /api/refresh/policies`
- `GET /api/refresh/schema-hash`
- `GET /api/refresh/status`
- `POST /api/refresh/dataset-settings`
- `POST /api/refresh/schedule`
- `POST /api/refresh/trigger-dataset`
- `POST /api/refresh/trigger-source`
- `POST /api/refresh/issues`
- `POST /api/refresh/validate-dependencies`
- `POST /api/refresh/tick`

The refresh MCP tools in the sweep are:

- `inspect_schema`
- `get_schema_hash`
- `get_dependency_map`
- `list_data_sources`
- `list_datasets`
- `list_charts`
- `get_refresh_policies`
- `get_refresh_status`
- `get_refresh_history`
- `get_refresh_audit`
- `validate_dependencies`
- `report_refresh_issue`
- `update_dataset_refresh_settings`
- `set_refresh_schedule`
- `trigger_source_refresh`
- `trigger_dataset_refresh`

## Bugs fixed in this phase

`list_datasets` used `listDatasets`.
That list includes an organization dataset from another workspace.
The refresh list now uses `listVisibleWorkspaceDatasets`.

`get_schema_hash` accepted a dataset that the caller can see through organization visibility.
The call then wrote a schema snapshot in the owner workspace.
The call now returns `not_found` when the dataset workspace is not the caller workspace.

`get_dependency_map` treated that same dataset as visible.
The map now requires the dataset to belong to the caller workspace.

## Token revoke decision

`DELETE /api/tokens/$id` needs a browser session with write scope.
The route does not check the workspace role.
A viewer can revoke a credential that the viewer owns.
The revoke matches `userId`.
A viewer cannot revoke another person credential.
The missing id returns `not_found`.

This behavior is allowed.
A person must be able to revoke a credential that the person owns.
The test is `lets a viewer revoke a credential that the viewer owns`.

## Out of scope

This phase does not run a load test against the demo.
This phase does not call a model.
This phase does not change production config.
