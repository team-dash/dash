import { DATASET_PAGE_SIZE } from "@dash/core";
import { describe, expect, it } from "vitest";
import { datasetRowsPath } from "./dataset-rows.ts";

describe("dataset preview path", () => {
  it("asks for one page", () => {
    expect(datasetRowsPath("abc", 100)).toBe(
      `/api/datasets/abc/rows?offset=100&limit=${DATASET_PAGE_SIZE}`,
    );
    expect(datasetRowsPath("a/b", 0, DATASET_PAGE_SIZE)).toBe(
      `/api/datasets/a%2Fb/rows?offset=0&limit=${DATASET_PAGE_SIZE}`,
    );
  });
});
