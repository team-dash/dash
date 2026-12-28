# ADR 0035: Refresh schedules

## Status

Accepted. This change implements schedule storage, next-run computation, and the due-schedule scan.

## Final code

The job claimer shipped in ADR 0036.
The sentence that a later phase can claim queued schedule jobs is superseded.
This project still adds no production cron.

## Context

A dataset can refresh on a schedule.
The schedule must keep the user time zone.
The host can sleep.
This project adds no paid scheduler.

## Decision

- Dash stores one schedule for one dataset in `refresh_schedules`.
- A schedule kind is every N minutes, hourly, daily, weekly, monthly, custom cron, or manual.
- The minimum interval is 15 minutes.
- A missing time zone uses UTC.
- `nextRunAt` is UTC.
- A monthly day past the month length runs on the last day of that month.
- A custom cron minute step or minute list must keep every gap at 15 minutes or more, including the wrap to the next hour.
- A custom cron field accepts `*`, `*/N`, one integer, or a comma list of integers. A range, a name, or an empty list item is not valid.
- An every-N-minutes schedule stores `intervalMinutes` from 15 to 1440. The next run is the next epoch-aligned slot.
- Weekday 7 means Sunday.
- A cron with no next run in 8 years is `schedule_invalid`.
- `groupId` is a label only. Group execution is left to a later phase.
- The scan sets `lastRunAt` when it consumes a due slot.
- A successful refresh sets `lastRefreshAt`. See ADR 0045.
- A DST gap moves to the next valid minute.
- A repeated DST hour runs once.
- Missed due times coalesce into one due event.
- `POST /api/refresh/tick` and an in-process scan run the same scan.
- The tick call needs the Data Management role and write scope.
- A Data Analyst or a viewer gets `role_forbidden` on tick. The schedule stays unchanged.
- When the execution switch is off, the scan advances the schedule and enqueues nothing.
- Local and non-demo hosts keep refresh execution off. The demo host switch is in ADR 0044.
- `set_refresh_schedule` needs the Data Management role, write scope, and the creator or a workspace manager.

## Consequences

- A later phase can claim queued schedule jobs.
- This change adds no production cron and no new paid service.
