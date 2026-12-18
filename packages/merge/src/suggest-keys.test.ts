import { describe, expect, it } from "vitest";
import { suggestJoinKeys } from "./suggest-keys.ts";

describe("suggestJoinKeys", () => {
  it("ranks the same name first and uses number coercion for a text key", () => {
    const suggestions = suggestJoinKeys({
      leftColumns: [
        { name: "email", type: "text", nullable: false },
        { name: "id", type: "text", nullable: false },
        { name: "flag", type: "boolean", nullable: false },
      ],
      rightColumns: [
        { name: "email", type: "string", nullable: false },
        { name: "id", type: "integer", nullable: false },
        { name: "created", type: "timestamp", nullable: false },
      ],
    });
    expect(suggestions.map((item) => `${item.rank}:${item.left}=${item.right}:${item.keyCoercion}`)).toEqual([
      "1:email=email:strict",
      "2:id=id:number",
    ]);
    expect(suggestions[0]?.reasons).toContain("same name");
    expect(suggestions[0]?.reasons).toContain("same type");
    expect(suggestions[1]?.reasons).toContain("compatible types");
  });

  it("uses the key type families for a wrapped column type", () => {
    const suggestions = suggestJoinKeys({
      leftColumns: [{ name: "id", type: "Nullable(Int32)", nullable: true }],
      rightColumns: [{ name: "id", type: "varchar(32)", nullable: true }],
    });
    expect(suggestions[0]?.keyCoercion).toBe("number");
    expect(suggestions[0]?.score).toBeGreaterThan(0);
  });

  it("keeps a pair with different names when the sampled values overlap", () => {
    const leftColumns = [{ name: "alpha", type: "text", nullable: false }];
    const rightColumns = [{ name: "zebra", type: "text", nullable: false }];
    expect(suggestJoinKeys({ leftColumns, rightColumns })).toEqual([]);
    const sampled = suggestJoinKeys({
      leftColumns,
      rightColumns,
      leftRows: [{ alpha: "k1" }, { alpha: "k2" }],
      rightRows: [{ zebra: "k1" }, { zebra: "k2" }],
    });
    expect(sampled).toHaveLength(1);
    expect(sampled[0]).toMatchObject({ left: "alpha", right: "zebra", overlap: 1, rank: 1 });
    expect(sampled[0]?.reasons).toContain("shared values");
  });
});
