import { DATASET_PAGE_SIZE } from "@dash/core";

/** The path for one preview page. The limit stays at one page. */
export function datasetRowsPath(id: string, offset: number, limit = DATASET_PAGE_SIZE): string {
  const params = new URLSearchParams({
    offset: String(offset),
    limit: String(limit),
  });
  return `/api/datasets/${encodeURIComponent(id)}/rows?${params.toString()}`;
}
