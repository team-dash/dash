# ADR 0036: Refresh jobs

## Status

Accepted. This change adds the refresh job queue, the lease claim, and the job runner.

## Final code

The Refresh page shipped in ADR 0037.
The sentence that a later phase can add the refresh page is superseded.
A finished job expires after 14 days.

## Context

Phase 6 stores schedules and scans due rows.
Some enqueue paths still ran while the switch was off.
A job needs a durable claim, a retry, and a last good snapshot.

## Decision

- Every enqueue path checks the refresh switch.
- `trigger_dataset_refresh` and `trigger_source_refresh` return `refresh_disabled` while the switch is off.
- `onSourceDataChange` queues no job while the switch is off. The source update still completes.
- The schedule scan advances a due row and enqueues nothing while the switch is off.
- A job key is the hash of workspace, target, kind, trigger, and slot.
- A repeated tick, event, or retry with the same slot returns the active job.
- One dataset has at most one queued or leased job for the same trigger.
- A second manual trigger returns the active manual job for that dataset.
- One workspace has at most one leased job.
- One dataset and one source have at most one leased job.
- A claim is one update from `queued` to `leased`.
- A lease lasts 5 minutes. The runner extends the lease every 30 seconds.
- A stale lease returns to the queue. A worker that lost the lease does not apply rows.
- A workspace can enqueue 30 jobs in one minute. A later enqueue returns `rate_limited`.
- When the scan hits the rate limit, the due row stays due.
- A failed attempt waits about 1 second, then doubles, with jitter, and a cap of 15 minutes.
- After 8 attempts the job status is `failed`.
- A failed or partial refresh keeps the last good snapshot.
- A schema hash mismatch stops the job with `schema_drift` and does not apply rows.
- A revoked or expired credential stops a new claim. The job status is `failed` with `credential_revoked`.
- A credential that becomes invalid during a lease stops the apply step with `credential_revoked`.
- A leased job that does not finish returns to the queue after the lease ends.
- `refresh_audit` is append-only.
- `get_refresh_audit` returns audit rows. Data Analyst can read. Only Data Management can trigger.
- Local and non-demo hosts keep refresh execution off. The demo host switch is in ADR 0044.

## Consequences

- A later phase can add the refresh page on this queue.
- This change adds no production cron and no new paid service.
