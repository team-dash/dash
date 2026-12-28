# ADR 0033: Auto refresh on source update

## Status

Accepted. This change implements the dataset auto refresh flag from [ADR 0030](0030-agent-refresh-architecture.md).
It does not add a scheduler.
Local and non-demo hosts keep refresh execution off.
The demo host switch is in ADR 0044.

## Final code

The role gate is in place.
A Data Analyst cannot change the flag.
The sentence that agent credential roles stay a later phase is superseded.
The sentence that a later phase can add the scheduler is superseded by ADR 0035 and ADR 0036.

## Context

ADR 0030 asks for `auto_refresh_on_source_update` with default false.
A source-update event must not change a dataset whose flag is false.
Manual refresh and a dataset schedule must still work.
Live charts must keep the live query path by default.

## Decision

- Each dataset stores `auto_refresh_on_source_update`.
- A missing field reads as false.
- A new dataset stores false.
- The dataset details page shows the label `Automatically refresh when source data updates`.
- The helper text is the text in the design document.
- One service function handles a source refresh or a source data change.
- That function uses the Phase 3 detectors and `dependency_edges`.
- Only a dataset with the flag true is queued.
- A dataset with the flag false keeps its current snapshot.
- Manual refresh and a schedule trigger ignore the flag.
- Query widgets stay live by default.
- An opt-in materialization path stores a snapshot for a query widget.
- Dash keeps at most 3 good snapshot versions.
- MCP and REST expose `get_refresh_policies` and `update_dataset_refresh_settings`.
- A write needs the `write` scope and the creator or a workspace manager.
- The role gate lives in one function for the later Data Management role.
- Execution needs `DASH_REFRESH_EXECUTION` and `settings` document `refresh_execution`.
- An absent or bad switch value fails closed.
- This change does not read or write `refresh_jobs` or `refresh_control`.

## Consequences

- Current datasets keep their stored rows after a source update.
- A later phase can add the scheduler and the job claimer.
- Agent credential roles stay a later phase.
