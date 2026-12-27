# ADR 0034: Agent roles and credentials

## Status

Accepted. This change implements agent credentials and the Data Analyst and Data Management roles.

## Final code

The scheduler and the job queue shipped in later phases.
The sentence that a later phase can add the scheduler is superseded.
The tool guide is [refresh tools for agents](../agents/refresh-tools.md).

## Context

A user connects an agent over MCP.
The agent needs a scoped credential and one role.
A missing role must fail closed.

## Decision

- Dash stores agent credentials in `agent_credentials`.
- Dash stores only a hash of the secret.
- Dash shows the secret once.
- Revocation takes effect on the next request.
- Existing `dash_live_` tokens and OAuth agents still work on `/mcp`.
- The consent screen and agent token form require Data Analyst or Data Management.
- Nothing is preselected.
- A credential with no role is Data Analyst.
- One permission gate enforces the role for MCP and REST.
- A denied call returns `role_forbidden`.
- Data Analyst can use the read tools and `report_refresh_issue`.
- Data Management can also set a schedule, change refresh settings, and trigger a refresh.
- A source trigger queues only a dataset with `auto_refresh_on_source_update` on.
- A schedule interval must be at least 15 minutes.
- Triggers only queue jobs.
- Dash writes `refresh_audit` for each write, trigger, and role denial.
- The Data Manager prompt is version 2.

## Consequences

- A later phase can add the scheduler.
- A user changes a role by issuing a new credential.
