# Import a merged dataset

The import stores a merged table in one workspace. It does not run the merge. A model writes the spec and calls a Dash tool. The tool calls this import. The Datasets tab does not start an import.

`schema`, `rows`, and `rowCount` match `MergeResult` from `@dash/merge`. `spec` matches `MergeSpec` from that package. This import does not import `@dash/merge`, so it builds before that package lands.

The types live in `@dash/core`: `MergedDatasetInput`, `MergeSpec`, `DatasetImportSummary`, `DatasetRecord`, and `DatasetPage`.

## Request

Send `POST /api/datasets/import`.

The caller needs write access to the workspace. A session sends `X-Dash-Workspace-Id`. A token uses the workspace of that token. No browser page is required.

The body is JSON:

- `name`: the dataset name. Use 1 to 80 characters.
- `description`: optional text. Use at most 2,000 characters.
- `prompt`: optional. The model prompt. Use at most 8,000 characters. Omit it when you have no prompt.
- `spec`: optional. The `MergeSpec` the model wrote. Omit it when you have no spec.
- `schema`: the columns from `MergeResult.schema`. Each column has `name`, `type`, and `nullable`.
- `rows`: the merged rows from `MergeResult.rows`. Each row has every schema column.
- `rowCount`: optional. Set it to `rows.length`, the same value as `MergeResult.rowCount`.
- `truncated`: optional. Set this to true when the caller stopped before the last row.

`spec.sourceA` and `spec.sourceB` each have `dataSourceId` and `resource`. The two sides must name different resources. Each data source must already exist.

`spec.joinType` is `inner`, `left`, or `full`. `spec.keys` has 1 to 8 pairs. Each pair has `left` and `right`. `spec.columns` has 1 to 64 entries. Each entry has `output`, `source` (`a` or `b`), `column`, and an optional `coerce`. `spec.filters` has 0 to 32 filters. `spec.dedupe` is `all`, `first`, or `last`. `spec.keyCoercion` is `strict`, `string`, or `number`.

`spec.guard` is optional. `spec.guard.maxRatio` is the largest fan-out ratio. The default is 1.5. A ratio above that limit blocks `run_merge` until the user agrees. A many-to-many key also blocks the save.

The schema names must match `spec.columns` in order. `spec.outputSchema`, when present, must match `schema`.

A column name starts with a letter or `_`. Then it uses letters, digits, `_`, or `-`.

A cell is a string of at most 1,000 characters, a finite number, a boolean, null, a short array, or an object of those values. A null cell is valid only when the column is nullable. One row can use at most 32 KiB of JSON. One import accepts at most 100,000 rows and 64 columns.

## Result

A success response has status 201 and a `summary` object:

- `id`: the dataset id
- `name`
- `rowCount`
- `schema`
- `url`: a link that opens this dataset in the Datasets tab

The summary has no rows. Give `url` to the user.

The stored provenance keeps the prompt and the spec when the caller sent them. It also keeps the two data sources from the spec. A missing prompt is stored as null. A missing spec is stored as null.

`truncated` is true when the saved rows are a partial merge. `rowCount` is the number of stored rows.

## Failure

Validation failure stores nothing. The status is 400.

- `invalid_body`: the JSON or a field is not valid. This includes a `rowCount` that does not match `rows`.
- `invalid_spec`: the spec is not valid, or the two sides are the same resource.
- `invalid_schema`: the schema is not valid, or it does not match the spec.
- `invalid_row`: a row does not match the schema, or a row is too large.
- `source_not_found`: a data source in the spec does not exist.

When a write fails after a partial save, the service deletes that part. The status is 500 and the code is `import_failed`.

## Read

`GET /api/datasets` lists the datasets of the workspace and the datasets that other people share with you. A list item has no rows.

`GET /api/datasets/:id` returns one dataset. A dataset that you cannot see gets status 404.

`GET /api/datasets/:id/rows?offset=0&limit=100` returns one page. `limit` is a whole number from 1 to 200. The default is 100. The page has `rows`, `offset`, `limit`, `rowCount`, `schema`, and `truncated`.

A viewer can list and preview. An editor can import.

## Visibility

Each dataset has a `visibility` value. A new dataset has the kind `workspace`.

- `workspace`: each person with access to the owner workspace can see the dataset.
- `organization`: each person in the organization can see the dataset.
- `people`: only the creator, the people in `userIds`, and the managers of the owner workspace can see the dataset.

To change the visibility, send `PATCH /api/datasets/:id` from a browser session:

```json
{ "visibility": { "kind": "people", "userIds": ["user-id-1", "user-id-2"] } }
```

The creator or a manager of the owner workspace can send this request. That person must have editor access to the owner workspace. The reply has the changed dataset. See [ADR 0022](adr/0022-dataset-visibility.md).

The service returns status 400 with the code `invalid_visibility` or `unknown_person` for a bad value. It returns status 403 for an API token or a person who cannot manage the dataset.

The Datasets tab lists all the datasets of the workspace. Select a dataset to open its details. The `dataset` search value holds the id of the open dataset.

The details page shows the provenance, who can see the dataset, and the rows. The schema stays hidden until you click **Show schema**. A person who can manage the dataset clicks **Change access** to change the visibility. The tab requests one page of 100 rows. The tab does not load the full table. The tab does not ask the model for a merge.
