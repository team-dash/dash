import type { DataAdapter } from "@dash/core";
import {
  MERGE_TOOL_ROW_LIMIT,
  previewMergeSources,
  runMergeSpec,
  type MergePreviewInput,
  type MergePreviewReader,
} from "@dash/merge";

export type MergeToolBody = { isError: true; text: string } | { isError: false; value: unknown };

/** Body for `inspect_merge_sources`. The MCP route turns this into tool text. */
export async function inspectMergeSources(input: MergePreviewInput, reader: MergePreviewReader): Promise<MergeToolBody> {
  const result = await previewMergeSources(input, reader);
  if (!result.ok) return { isError: true, text: result.message };
  return {
    isError: false,
    value: {
      sourceA: result.sourceA,
      sourceB: result.sourceB,
      mergeSpecSchema: result.mergeSpecSchema,
    },
  };
}

/** Body for `merge_data`. The model sends the spec. */
export async function mergeData(
  input: unknown,
  open: (dataSourceId: string) => Promise<DataAdapter>,
): Promise<MergeToolBody> {
  const result = await runMergeSpec(input, open, { maxOutputRows: MERGE_TOOL_ROW_LIMIT });
  if (!result.ok) return { isError: true, text: result.message };
  return { isError: false, value: { schema: result.schema, rows: result.rows, rowCount: result.rowCount } };
}
