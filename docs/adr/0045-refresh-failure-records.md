# ADR 0045: Refresh failure records

## Status

Accepted. This change records why a refresh failed and keeps schedule times accurate.

## Context

A stored dataset spec keeps the output schema from the save.
The save can mark a column nullable when a result row holds null.
A Mongo schema sample can miss that null and derive nullable false.
The refresh then rejects the stored spec.
The runner mapped that error to `refresh_failed` and dropped the message.

A failed job returned to `queued` with a short delay.
The runner polls every 15 seconds, so the same job ran again at once.
The schedule scan wrote `lastRunAt` on each due slot.
The Refresh page showed that time as `lastRefreshAt`.

The demo boot write stores one audit row in workspace `system`.
The workspace audit read filtered that row out.

A refresh used `{ includeUnowned: false }` for every job.
An admin browser session in that admin personal workspace can query a source with no owner.
The refresh then failed with `Data source not found`.
The dataset still showed stored rows in the app.

A later demo job still failed with the same error.
The dataset workspace list did not include the Demo Corp sources.
The owner could query those sources in the owner personal workspace.

A later demo check found the reverse shape.
The dataset lived in the owner personal workspace.
The referenced sources lived in the Fernway workspace.
A personal workspace read of those source ids returned not found.
The owner could query those sources in Fernway.

A later demo job named the stored source workspace.
The source document stored another user personal workspace.
The sample record named Fernway for that source.
Fernway can read a source that the sample record names.
The refresh checked only the stored source workspace.

## Decision

- A refresh derives the output schema from the live sources for validation.
- The refresh keeps the stored dataset columns for later readers.
- A refresh stops with `schema_drift` when a column name or type family changes.
- The history row records the new schema hash on that drift.
- A refresh uses the source rules of the dataset workspace.
- A refresh also uses the source rules of the owner personal workspace.
- A refresh can use a source when the owner can query that source in a workspace the owner can open.
- That check uses the same read rule as an interactive query.
- The sample workspace can read a source that the sample record names.
- The runner checks that owner access at each lookup.
- An organization admin can open each shared workspace.
- A member needs a current membership row for that shared workspace.
- The runner re-checks that owner at run time.
- A missing owner, a pending account, or a lost workspace stops the job.
- An admin personal workspace can use a source with no owner.
- A shared workspace query cannot use a source with no owner.
- The sample workspace can use a source that the sample record names.
- A token still cannot use a source with no owner.
- A token job and a member job cannot use a source that the dataset owner cannot query.
- A failed job stores `errorStage` and a safe message.
- A failed history row stores the same `errorStage`.
- The message has no host, URI, credential, or row value.
- A source lookup miss names the source id, the field, the owner result, and the scopes.
- The same text goes on the job, the history row, and the audit row.
- A build failure marks the job `failed` on that attempt.
- A timeout can retry. The first retry waits at least 30 seconds. The attempt cap stays 8.
- The scan still writes `lastRunAt` when it consumes a due slot.
- A successful refresh writes `lastRefreshAt`.
- The Refresh page reads `lastRefreshAt` for the last success.
- One history row records one attempt.
- A failed history row has `rowCount` null and `snapshotId` null.
- A successful history row stores the new `rowCount` and `snapshotId`.
- The boot write stores one audit row in workspace `system`.
- The first refresh check writes that row when the demo gates hold.
- A workspace audit read returns rows for that workspace.
- That read also returns the system boot row for `refresh_execution`.
- That system row holds no tenant data.
- A read for one dataset does not return the system boot row.
- A concurrent boot write keeps one settings document and one audit row.

## Consequences

- An operator can read the failure stage without a secret.
- A failed build marks the job failed and leaves the queue.
- A failed attempt does not move `lastRefreshAt`.
- A workspace admin can see the demo switch change in the audit.
- A refresh can use a source from the dataset workspace.
- A refresh can also use a source from the owner personal workspace.
- A refresh can also use a source from a workspace that the owner can open.
- That refresh check uses the same read rule as an interactive query.
- An admin owner refresh can use a source with no owner.
- A lookup miss message names the missing id and the scopes.
