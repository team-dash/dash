# ADR 0022: Dataset visibility

## Status

Accepted

## Context

A merged dataset belongs to one workspace. Before this change, only the people with access to that workspace could see it. A team must share a dataset with the entire organization. A person must also limit a dataset to specific people, for example a dataset with salary data.

## Decision

- Each dataset has a `visibility` value. The value has a `kind` and a list of `userIds`.
- `workspace` is the default. Each person with access to the owner workspace can see the dataset. A dataset without a stored value has this kind.
- `organization`: each account in the organization can see the dataset from each workspace.
- `people`: the creator and the people in `userIds` can see the dataset from each workspace. The list holds organization accounts only. The list does not hold the creator. The list holds 100 people or fewer.
- The managers of the owner workspace also see a `people` dataset in that workspace. A dataset then always has a person who can manage it.
- The creator or a manager of the owner workspace can change the visibility. That person must have editor access and must select the owner workspace.
- `PATCH /api/datasets/:id` with `{ "visibility": { "kind": "people", "userIds": ["..."] } }` changes the visibility. Only a browser session can do this. An API token cannot share data.
- `GET /api/datasets` lists the datasets of the selected workspace and the datasets that other workspaces share with the person. Each record has `visibility` and `canManage`.
- A person who sees a dataset from a different workspace can read it, preview it, and export it. That person cannot delete it or change its visibility.
- `run_merge` replaces a dataset of the selected workspace only. A shared dataset with the same name does not block a merge.

## Consequences

- Workspace privacy no longer limits all datasets. A creator can share a dataset outside the owner workspace.
- A dataset link opens the owner workspace. A person without access to that workspace opens the Datasets tab from a different workspace.
- An organization admin does not see a `people` dataset of a personal workspace without a grant. This rule agrees with [ADR 0009](0009-organization-workspaces.md).
