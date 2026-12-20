# Refresh tools for agents

Dash exposes refresh tools over MCP. Any MCP client can call them. Refresh does not run in this release. Read the tool description and the input schema on the tool list. This page is the same contract in one place.

REST uses `/api/datasets/:id/refresh`, `/api/datasets/:id/refresh/approve`, `/api/datasets/:id/refresh/cancel`, `/api/refresh-jobs/:id`, and `/api/refresh-jobs/:id/cancel`. REST needs the `write` scope. MCP needs the `mcp` scope and the `write` scope.

## Tools

### refresh_dataset

Ask Dash to refresh a saved dataset.

| Param | Meaning |
| --- | --- |
| `datasetId` | Id of a dataset in the owner workspace. |

The caller must select the owner workspace. The caller must be the creator or a workspace manager. A viewer cannot call this tool.

Dash checks the recipe first. An imported spec or a legacy spec returns `refresh_approval_required`. A source change or an audience change returns `refresh_reapproval_required`. A dataset marked sensitive returns `refresh_sensitive`. When the checks pass, the kill switches still return `refresh_disabled` or `refresh_paused`.

Example:

```json
{ "datasetId": "ds_123" }
```

### get_refresh_status

Read detailed status for a dataset or a job.

| Param | Meaning |
| --- | --- |
| `datasetId` | Dataset id. Omit it when you give `jobId`. |
| `jobId` | Job id. Omit it when you give `datasetId`. |

The result has `mode`, `pause`, `publicationActive`, and `job`. A missing id and an inaccessible id return the same `not_found` error.

### cancel_refresh

Cancel a refresh job.

| Param | Meaning |
| --- | --- |
| `datasetId` | Dataset id. Omit it when you give `jobId`. |
| `jobId` | Job id. Omit it when you give `datasetId`. |

A missing id and an inaccessible id return the same `not_found` error.

### approve_refresh_recipe

Approve a recipe after a preview.

| Param | Meaning |
| --- | --- |
| `datasetId` | Id of a dataset in the owner workspace. |
| `confirmed` | True only after the user confirms the preview. |

Use this tool for an imported spec, a legacy spec, or a recipe that paused after a source change or an audience change.

## Errors

An error is JSON. `ok` is false. `code` is stable. `message` tells you what to do next.

| Code | Meaning |
| --- | --- |
| `not_found` | Use an id that you can manage in the owner workspace. |
| `forbidden` | Use the creator or a workspace manager. |
| `refresh_scope` | Use a token with the write scope. MCP also needs the mcp scope. |
| `refresh_approval_required` | Preview the dataset. Then call `approve_refresh_recipe`. |
| `refresh_reapproval_required` | Preview the dataset. Then approve the recipe again. |
| `refresh_sensitive` | This dataset cannot refresh. |
| `refresh_disabled` | Refresh is off. |
| `refresh_paused` | Refresh is paused. |
| `confirmation_required` | Set `confirmed` to true after the preview. |
| `invalid_spec` | The dataset has no recipe to approve. |
| `invalid_body` | Give a dataset id or a job id. |
| `unauthenticated` | Sign in again. |
