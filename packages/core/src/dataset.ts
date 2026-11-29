/**
 * A saved table in one workspace. The Datasets tab lists these records.
 * Export reads this shape. It does not create or merge a dataset.
 */
export interface DatasetColumn {
  name: string;
  /**
   * Canonical export type, or a source type such as `text` or `timestamptz`.
   * Export maps the name to a canonical type.
   */
  type: string;
  nullable: boolean;
}

/** One stored dataset. Rows keep the column values that export writes. */
export interface DatasetRecord {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  columns: DatasetColumn[];
  rows: Record<string, unknown>[];
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

/** The most columns that one export accepts. */
export const MAX_DATASET_COLUMNS = 100;

/** The most rows that one export accepts. */
export const MAX_DATASET_ROWS = 100_000;
