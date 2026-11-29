# ADR 0021: Merged dataset import

## Status

Accepted

## Context

A model writes a merge spec and calls a Dash tool. The tool in a later change is `run_merge`. That tool needs a place to store the rows. The Datasets tab must show the result. A preview must not send every row to the browser. Dash has no dataset collection. Dashboards, data sources, and accounts already live in the app MongoDB database.

`@dash/merge` defines `MergeSpec` and returns `{ schema, rows, rowCount }` from `executeMerge`. That package can land after this change.

## Decision

- A dataset belongs to one workspace. The collections are `datasets` and `dataset_rows`.
- `datasets` stores the name, the schema, the row count, and the provenance. The rows stay out of that document.
- `dataset_rows` stores the rows in groups of 200. A preview reads only the groups for the requested page.
- The import input is `MergedDatasetInput` in `@dash/core`. `schema`, `rows`, and `rowCount` match `MergeResult`. `spec` matches `MergeSpec`. This package does not import `@dash/merge`.
- The caller can omit `prompt` and `spec`. The import stores null for each omitted value. When `spec` is present, the provenance also stores the two data sources.
- The import reply is `DatasetImportSummary`: the id, the name, the row count, the schema, and a link to the dataset in the Datasets tab.
- `truncated` marks a partial merge. The saved row count is the number of stored rows.
- A failed import leaves no dataset and no rows.
- A viewer can list and preview. An editor can import.
- The merge engine, the export, and the `run_merge` tool are separate changes.

## Consequences

A model tool can import a merge without a browser page. The link opens the dataset. The Datasets tab can show a large merge. A later export can read the same pages. See [Import a merged dataset](../dataset-import.md).
