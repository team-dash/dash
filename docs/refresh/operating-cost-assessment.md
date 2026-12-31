# Refresh operating cost assessment

This note separates two cost groups.
The first group moves to the agent that the user connects.
The second group stays on the Dash platform.
Dash makes no model call.
Platform-funded AI inference is zero.

The test `has no model SDK import on the refresh path` in `packages/web/src/server/refresh/dod.test.ts` enforces that rule.
The test reads each refresh source file and each refresh REST route.
The test also reads the root `package.json` and the `@dash/web` `package.json`.
A model SDK import or a model SDK package name fails the test.

This note uses the limits in the current code.
Each limit cites a file and a line.
A value that the code does not measure is an assumption.
A value that the code does not store as its own constant is a derived value.
This note does not run a load test.
This note does not change production config.

## Costs that move to the connected agent

The user pays the connected agent for these tasks:

- The agent reasons about a schema, a schedule, or a failure.
- The agent uses tokens for prompts, tool results, and replies.
- The agent decides to set, pause, or change a schedule.
- The agent diagnoses a failed job, a schema drift, or a stale snapshot.

Dash stores the result of a tool call.
Dash does not store the agent prompt tokens.
Dash does not bill the agent vendor.

## Unavoidable platform costs

These costs stay on Dash even when the agent does that work:

- Source queries during schema inspect, hash, detect, and dataset rebuild.
- Snapshot storage for dataset rows and for schema hashes.
- Compute for the due-schedule scan, the job claim, and the job execute path.
- Network between the container, MongoDB, and each data source.
- MongoDB growth from jobs, history, audit rows, and schema hashes.

The customer warehouse still bills the customer for a source query.
Dash still pays for the container time and the MongoDB store.

## Code limits that bound the cost

| Limit | Code value | Source |
| --- | --- | --- |
| Enqueue cap for one workspace | 30 jobs in 60 seconds | `WORKSPACE_ENQUEUE_CAP` at `packages/web/src/server/refresh/queue.ts:23`. Window at `packages/web/src/server/refresh/queue.ts:24`. |
| Leased jobs for one workspace | 1 | `WORKSPACE_RUNNING_CAP` at `packages/web/src/server/refresh/queue.ts:22`. Unique index at `packages/web/src/server/db-collections.ts:182`. |
| Leased jobs for one dataset | 1 | Unique index at `packages/web/src/server/db-collections.ts:190`. |
| Leased jobs for one source | 1 | Unique index at `packages/web/src/server/db-collections.ts:198`. The index applies when the job stores a source id. |
| Job lease | 5 minutes | `JOB_LEASE_MS` at `packages/web/src/server/refresh/queue.ts:17`. |
| Lease heartbeat | 30 seconds | `JOB_HEARTBEAT_MS` at `packages/web/src/server/refresh/queue.ts:18`. |
| Retry count | 8 | `JOB_MAX_ATTEMPTS` at `packages/web/src/server/refresh/queue.ts:19`. |
| Retry backoff cap | 15 minutes | `JOB_BACKOFF_CAP_MS` at `packages/web/src/server/refresh/queue.ts:20`. |
| Minimum schedule interval | 15 minutes | `MIN_INTERVAL_MINUTES` at `packages/web/src/server/refresh/schedule.ts:1`. |
| Maximum every-N-minutes interval | 1440 minutes | `MAX_INTERVAL_MINUTES` at `packages/web/src/server/refresh/schedule.ts:2`. |
| Due rows in one scan | 100 | `SCAN_ROW_CAP` at `packages/web/src/server/refresh/scan.ts:8`. |
| In-process scan period | 60 seconds | Literal `60_000` at `packages/web/src/server/refresh/scan.ts:104`. |
| In-process job runner period | 15 seconds | Literal `15_000` at `packages/web/src/server/refresh/runner.ts:334`. |
| Jobs drained in one runner pass | 5 | Default argument at `packages/web/src/server/refresh/runner.ts:310`. |
| Dataset row cap | 100000 | `MAX_MERGED_DATASET_ROWS` at `packages/core/src/dataset.ts:7`. Merge default at `packages/merge/src/source-read.ts:23`. |
| Dataset row chunk | 200 | `DATASET_CHUNK_ROWS` at `packages/web/src/server/services/datasets.ts:58`. |
| Good snapshot versions kept | 3 | `MAX_GOOD_SNAPSHOTS` at `packages/web/src/server/refresh/snapshots-data.ts:12`. |
| Schema snapshot TTL | 90 days | `TTL_MS` at `packages/web/src/server/refresh/snapshots.ts:6`. TTL index at `packages/web/src/server/db-collections.ts:135`. |
| Refresh page failure rows | 200 | `FAILURE_CAP` at `packages/web/src/server/refresh/page.ts:22`. |
| Refresh page credential rows | 100 | `CREDENTIAL_CAP` at `packages/web/src/server/refresh/page.ts:21`. |
| Audit page size | 100 | Literal at `packages/web/src/server/refresh/actions.ts:143`. Page route clamp at `packages/web/src/routes/api/refresh.page.ts:18`. |
| History rows in one read | 100 | Literal at `packages/web/src/server/refresh/actions.ts:114`. |
| Adapter query page | 10000 rows | `MAX_LIMIT` at `packages/core/src/query.ts:56`. |
| Container instances | 1 | `max_instances` at `wrangler.jsonc:30`. |
| Container memory | 1 GiB | Instance type `basic` at `wrangler.jsonc:31`. Memory at `docs/adr/0006-dev-workers-container.md:18`. |
| Idle sleep | 1 hour | `sleepAfter` at `packages/container-worker/src/index.ts:27`. |

The workspace lease cap is the tightest concurrent bound for one workspace.
The dataset lease cap and the source lease cap still apply.
A manual job or a schedule job stores no source id.
The source lease cap does not apply to that job.
A source-update job stores the source id.
The source lease cap applies to that job.

A finished job expires after 14 days, a history row after 90 days, and an audit row after 365 days.
TTL indexes delete them.
Schema snapshots expire after 90 days.

## Per-unit estimates

Each estimate uses a code limit.
An assumption is labeled.
A derived value is labeled.

### One schema hash read

One `get_schema_hash` call for a source runs one schema inspect.
One call for a dataset reads the stored dataset schema.
A new hash writes one `schema_snapshots` row.
A repeat of the same hash writes no new row.

Assumption: one schema inspect is one source round trip.
The warehouse bills that round trip to the customer.

### One dataset refresh

One successful refresh does this work:

1. Inspect the schema of each source on the dataset.
2. Rebuild the dataset from the stored spec.
3. Write a new snapshot in chunks of 200 rows.
4. Keep at most 3 good snapshot versions.
5. Write one history row and one audit row.

The row cap is 100000.
A truncated rebuild fails with `refresh_partial`.
The last good snapshot stays in place.

Assumption: one rebuild reads each source resource once.
A dataset with two sources can make two source reads.

### One workspace minute

One workspace can enqueue at most 30 jobs in 60 seconds.
A later enqueue returns `rate_limited`.
One workspace can lease at most 1 job at a time.
One dataset can lease at most 1 job at a time.
One source can lease at most 1 job at a time when the job stores that source id.
The runner can finish at most 5 jobs in one 15 second pass.
The lease is 5 minutes, so a stuck job holds the workspace slot for at most 5 minutes after the last heartbeat miss.

### One dataset schedule

The minimum interval is 15 minutes.
Derived value: one dataset can become due at most 4 times in one hour.
Derived value: one dataset can become due at most 96 times in one day.
Those two values come from 60 divided by 15, and from 24 times 4.
A missed slot coalesces into one due event.

### One scan

One scan reads at most 100 due schedule rows.
The in-process scan runs every 60 seconds while the container is awake.
The scan stops when the container sleeps.
Scheduled refreshes pause after one idle hour on the free path.
This project adds no wake caller for that idle sleep.
`POST /api/refresh/tick` wakes the container and scans the caller workspace.

### Storage growth

One successful refresh can add:

- Up to 100000 dataset rows, in chunks of 200.
- One history row.
- One or more audit rows.
- One dataset schema hash when the hash is new.

Dash then deletes the oldest good snapshot when the count passes 3.
History and audit rows stay.

Assumption: one dataset row is at most 32 KiB, which is the store limit `MAX_ROW_BYTES` at `packages/web/src/server/services/datasets.ts:64`.
Three full snapshots of 100000 rows are the upper bound for one dataset.
Most datasets are smaller.

## Headline numbers

- Platform-funded AI inference: 0.
- Maximum enqueue rate: 30 jobs each minute for one workspace.
- Maximum leased jobs: 1 for one workspace, 1 for one dataset, and 1 for one source.
- Minimum schedule interval: 15 minutes.
- Maximum scheduled refreshes: 4 each hour for one dataset. This value is derived from the 15 minute minimum.
- Snapshot versions kept: 3.
- Dataset row cap: 100000.
- Schema hash TTL: 90 days.
- Extra scheduler spend on the free path: 0.

## Scheduler options for Cooper

The current scheduler is free.
The in-process scan runs while the container is awake.
An authenticated `POST /api/refresh/tick` runs the same scan for the caller workspace.
This project adds no cron and no new paid service.

Cooper can keep the free path.
Cooper can also choose a paid or quota-based wake path.
This note makes no recommendation that spends money.

| Option | What it does | Spend |
| --- | --- | --- |
| Free tick and in-process scan | Scan while the container is awake. A tick call wakes the scan. | No new scheduler spend. A tick can wake the container and use an awake hour. |
| Cloudflare Cron Trigger | A Worker cron can call the tick path on a timer. | Cloudflare bills the cron and the wake. Cooper must approve that spend. |
| Scheduled GitHub Action | A workflow can call the tick path on a timer. | GitHub bills the Action minutes. Cooper must approve that spend. |

A cron or an Action needs a credential and a production config change.
This phase does neither.

## What this note does not do

- This note does not add a Cloudflare Cron Trigger.
- This note does not add a scheduled GitHub Action.
- This note does not run a load test against the demo.
- This note does not measure a live MongoDB bill.
- The demo switch is in [ADR 0044](../adr/0044-demo-refresh-execution.md).
