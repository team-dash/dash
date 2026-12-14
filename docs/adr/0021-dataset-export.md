# ADR 0021: Dataset export

## Status

Accepted

## Context

A user exports a dataset to a destination provider. The Datasets tab can start the export. A model tool, `export_dataset`, can start the same export. The merge engine returns `schema` and `rows`. This ADR does not define the merge or the prompt screen.

## Decision

- `@dash/export` writes the rows. The web service calls it.
- `exportTabularDataset` accepts an in-memory dataset. `exportWorkspaceDataset` loads a saved dataset and calls the same function. Neither function needs the UI.
- The result is an `ExportReport`. It has `ok`, `code`, `message`, `destination`, `table`, `rowsWritten`, and `mode`.
- The destination has the data source id, the provider, and the data source name.
- An omitted mode is `create`. The service does not default to `replace`.
- `confirmReplace` must be true before replace deletes rows. A missing flag or a false flag does not replace rows. The model sets the flag only after the user agrees.
- `datasetFromMerge` accepts `{ schema, rows }` from `executeMerge` or `streamMerge`. See [ADR 0020](0020-merge-spec-and-engine.md).
- A saved dataset can store `columns` or the merge `schema`. Export reads either field.
- The merge type `number` becomes a decimal. A `date` value with a time becomes a timestamp.
- MongoDB and DocumentDB check field names on append. They do not store column types.
- Each adapter kind has a support row. An unsupported kind returns `export_unsupported` and a reason. Dash does not write. A kind with no writer is not supported.
- Neo4j export writes one node for each row. The label is the target name. The resource is `node.<label>`.
- Oracle export writes one table. The table name and the column names are uppercase.
- Snowflake export writes one table. The writer sends SQL through the Snowflake SQL API.
- Databricks export writes one table in the saved catalog. The writer sends SQL through the Statement Execution API.
- DynamoDB export writes one item for each row. The key attribute is `dash_key`.
- Elasticsearch and OpenSearch export writes one index. The index name is the target name. The index has no replica.
- Couchbase export writes one collection in the saved bucket and scope.
- Db2 export writes one table. The writer quotes each name. The adapter quotes the same name.
- SAP HANA export writes one table. The writer quotes each name. The adapter quotes the same name.

## Consequences

- The Datasets tab and `export_dataset` share one service.
- A model can read the destination, the table, the row count, and the error text from the report.
- Replace cannot run unless the caller sets `confirmReplace` to true.
