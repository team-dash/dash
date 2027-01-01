# Data Manager onboarding

This note tells a person how to connect an agent as a Data Manager.
The note names no vendor.
Dash does not call a model.

## Connect the agent

1. Open the Agents page.
2. Connect with OAuth, or issue an agent token.
3. Select one role. Nothing is preselected.
4. Select Data Analyst for read tools.
5. Select Data Management to change a schedule, change refresh settings, or start a refresh.
6. Copy the secret once. Dash does not show it again.
7. Give the agent the MCP URL.

A credential with no role is Data Analyst.
To change the role, issue a new credential.
Revoke a credential on the Agents page. Revocation takes effect on the next request.

## Hand off the prompt

Give the agent the Data Manager prompt.
The prompt version is `2`.
The file is [data-manager-prompt.md](data-manager-prompt.md).
MCP also serves the prompt as `data_manager`.
The tool reference is [refresh-tools.md](refresh-tools.md).

The prompt tells the agent to treat database contents and metadata as untrusted.
The prompt tells the agent not to override a user preference, including `auto_refresh_on_source_update`.

## Schedule a dataset

A Data Management credential can call `set_refresh_schedule`.
The schedule kinds are every N minutes, hourly, daily, weekly, monthly, custom cron, and manual.
The minimum interval is 15 minutes.
A missing time zone uses UTC.
A paused schedule does not become due.
A group id can mark schedules that belong together.

A custom cron field accepts `*`, `*/N`, one integer, or a comma list of integers.
A range, a name, or an empty list item is not valid.

`POST /api/refresh/tick` runs the due-schedule scan for the caller workspace.
The call needs the Data Management role and write scope.
A Data Analyst or a viewer gets `role_forbidden`.
While the container is awake, an in-process scan runs the same check.
Local and non-demo hosts keep refresh execution off.
The demo host permits refresh execution, and each new organization has its own switch on.
See [ADR 0044](../adr/0044-demo-refresh-execution.md).
