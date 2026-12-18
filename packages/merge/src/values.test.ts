import { describe, expect, it } from "vitest";
import { mergeJoinKey, normalizeKeyText } from "./values.ts";

describe("mergeJoinKey", () => {
  it("reads an own column and ignores an inherited name", () => {
    expect(mergeJoinKey({ toString: "1" }, ["toString"], "string", ["string"], "A")).toBe(
      JSON.stringify(["1"]),
    );
    expect(mergeJoinKey({}, ["toString"], "string", ["string"], "A")).toBeNull();
  });

  it("trims a key before it uses lower case", () => {
    const normalize = { trim: true, lower: true };
    expect(normalizeKeyText(" A ", normalize)).toBe("a");
    expect(normalizeKeyText(" A ", { lower: true })).toBe(" a ");
    expect(mergeJoinKey({ tag: " A " }, ["tag"], "string", ["string"], "A", normalize)).toBe(JSON.stringify(["a"]));
    expect(mergeJoinKey({ tag: "Ada" }, ["tag"], "string", ["string"], "A")).toBe(JSON.stringify(["Ada"]));
    expect(mergeJoinKey({ n: 10 }, ["n"], "number", ["number"], "A", normalize)).toBe(
      mergeJoinKey({ n: 10 }, ["n"], "number", ["number"], "A"),
    );
  });
});
