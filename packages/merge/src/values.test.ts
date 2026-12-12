import { describe, expect, it } from "vitest";
import { mergeJoinKey } from "./values.ts";

describe("mergeJoinKey", () => {
  it("reads an own column and ignores an inherited name", () => {
    expect(mergeJoinKey({ toString: "1" }, ["toString"], "string", ["string"], "A")).toBe(
      JSON.stringify(["1"]),
    );
    expect(mergeJoinKey({}, ["toString"], "string", ["string"], "A")).toBeNull();
  });
});
