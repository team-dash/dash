# ADR 0030: Refresh controls

## Status

Accepted

## Context

Dash will refresh a saved dataset in a later change. This change does not run a refresh. Refresh must stay off until a later release says that it can run. A missing or bad control must not start work. A workspace admin must not change a deployment control.

A notification means the data may have changed. The notification grants no read right, no query right, no publication right, and no sharing right. Only an authorized worker can publish a complete result. The last good version stays available to a person who still has access.

## Decision

- The server module `refresh-control` is the place that reads these controls.
- Six switches exist. The switches are webhook intake, scheduling, admission, claims, publication, and emergency cancel.
- Each switch is separate.
- The environment variable `DASH_REFRESH_DISABLED` is a second control.
- Dash turns refresh off when that variable is missing.
- Dash turns refresh off when a read of that variable fails.
- Dash turns refresh off when the value is not `0` and not `false`.
- The flag wins over the stored switches. A stored switch cannot start work while the flag is off.
- Operators store the switches in one MongoDB document. The collection name is `refresh_control`. The document id is `global`.
- The document stores the actor, the reason, the change time, and the revision.
- The document also stores the dataset ids that cannot refresh.
- A missing document blocks new work.
- A document that Dash cannot read blocks new work.
- A document with a bad shape blocks new work.
- Admission and claims then return `refresh_disabled`.
- `isCancelActive` is true in that same case, so a late result is not valid.
- When the flag is `0` or `false` and the document is valid, a switch that is off returns `refresh_paused`.
- `canAcceptWebhook`, `canSchedule`, `canAdmit`, `canClaim`, and `canPublish` are the checks. A later ticket must call the check before that step.
- A normal pause turns webhook intake, scheduling, admission, and claims off. It does not change publication. It does not change cancel. Active work can finish when publication is on and cancel is off.
- An emergency stop turns the five work switches off and turns cancel on.
- Only a deployment operator can change or read the document through this module.
- The operator id must be present in `DASH_REFRESH_OPERATOR_IDS`.
- A session user, a workspace role, and an MCP caller cannot change the document.
- An empty or unreadable operator list means that no person can write.
- Workspace routes and MCP do not expose these controls.
- A dataset id on the disabled list makes the checks return `refresh_disabled` for that dataset.
- These checks do not read source data. They do not publish a result. They do not share a dataset.
- Pause for the whole deployment, and a change to limits, stay on this operator path. A workspace admin cannot do either action.

## Consequences

- Refresh cannot start until an operator sets the flag to `0` or `false` and turns a switch on.
- A workspace admin cannot pause the deployment from a workspace screen.
- A later ticket must call the checks before intake, a schedule, admission, a claim, or publication.
- The document stores the latest change. It does not store a history list.
- No executor exists yet. The checks are ready for that later work.
