import { defaultStringifySearch } from "@tanstack/react-router";

interface DatasetRef {
  id: string;
  workspaceId: string;
}

/**
 * The browser address of one dataset.
 * The `workspace` search value opens the workspace that owns the dataset.
 * The `dataset` search value opens that dataset in the Datasets tab.
 */
export function datasetUrl(origin: string, dataset: DatasetRef): string {
  const url = new URL("/datasets", origin);
  url.search = defaultStringifySearch({ workspace: dataset.workspaceId, dataset: dataset.id });
  return url.href;
}
