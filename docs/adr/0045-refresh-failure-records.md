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

## Decision

- A refresh derives the output schema from the live sources.
- The refresh uses the live source schema for the output columns.
- A failed job stores a stage and a safe message.
- The message has no credential and no connection string.
- The same text goes on the job, the history row, and the audit row.
- A build failure marks the job `failed` on that attempt.
- A timeout can retry. The first retry waits at least 30 seconds. The attempt cap stays 8.
- The scan still writes `lastRunAt` when it consumes a due slot.
- A successful refresh writes `lastRefreshAt`.
- The Refresh page reads `lastRefreshAt` for the last success.
- One history row records one attempt.
- A failed history row has `rowCount` null and `snapshotId` null.
- A successful history row stores the new `rowCount` and `snapshotId`.
- The workspace audit read includes the demo boot row with actor `system`.

## Consequences

- An operator can read the failure stage without a secret.
- A failed build marks the job failed and leaves the queue.
- A failed attempt does not move `lastRefreshAt`.
