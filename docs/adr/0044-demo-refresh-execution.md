# ADR 0044: Demo refresh execution

## Status

Accepted. This change turns refresh execution on for the demo host only.

[ADR 0049](0049-one-database.md) replaces the boot write.
Dash now writes the `refresh_execution` document when it creates an organization.
`DASH_REFRESH_EXECUTION` still controls the server, and it stays off by default.

## Context

Refresh execution needs two controls.
`DASH_REFRESH_EXECUTION` must be `1` or `true`.
The `settings` document `refresh_execution` must have `enabled` true.
Any other value fails closed.

The demo host is `demo.dash.io`.
The Worker name is `dash-development`.
`wrangler.jsonc` is the demo Worker config.
The image default keeps `DEMO_ENVIRONMENT` false.
A local process has no refresh execution var.

Cooper approved the demo switch and the free tick.
This change adds no paid scheduler.
This change adds no new wake caller.

## Decision

- `containerEnv` copies `DASH_REFRESH_EXECUTION` into the container only when the value is `1` or `true`.
- `wrangler.jsonc` sets `DASH_REFRESH_EXECUTION` to `true` for Worker `dash-development`.
- The Dockerfile does not set `DASH_REFRESH_EXECUTION`.
- `wrangler.site.jsonc` does not set `DASH_REFRESH_EXECUTION`.
- At container boot, Dash writes the database control only when `DEMO_ENVIRONMENT` is true and `DASH_REFRESH_EXECUTION` is `1` or `true`.
- Nitro does not await plugins. The first refresh check waits for the boot write.
- The first refresh check writes the boot row when the demo gates hold.
- The boot write upserts `settings` document `_id: "refresh_execution"` with `enabled` true.
- The boot write stores one audit row. The actor is `system`. A second boot writes no second row.
- A concurrent boot write keeps one settings document and one audit row.
- A workspace audit read includes that system row. The row holds no tenant data.
- The boot write does not run when `DEMO_ENVIRONMENT` is false.
- The boot write does not read or write `refresh_control`.
- The boot write does not change leftover stored data.
- Per-dataset auto refresh flags stay as they are.

## Rollback

Remove `DASH_REFRESH_EXECUTION` from `wrangler.jsonc`, or set it to a value other than `1` or `true`.
Then redeploy the demo Worker.
The environment half then fails closed.
A leftover `settings` document with `enabled` true is harmless while the environment half is off.
Refresh execution stays off until both halves allow it.

## Free path limit

The in-process scan runs while the container is awake.
The container sleeps after one idle hour.
Scheduled refreshes pause while the container sleeps.
A later request wakes the container.
This change adds no Cloudflare Cron Trigger and no scheduled GitHub Action.

## Consequences

- Local runs and any host without the demo vars keep the switch off.
- The Refresh page still does not turn the switch on.
- Production config for any host other than the demo Worker stays unchanged.
