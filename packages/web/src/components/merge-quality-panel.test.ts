import type { MergeQuality } from "@dash/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MergeQualityPanel } from "./merge-quality-panel.tsx";

function quality(blocked: boolean): MergeQuality {
  const side = {
    rows: 2,
    matchedRows: 2,
    matchPercent: 100 as number | null,
    unmatchedRows: 0,
    unmatchedKeys: [] as string[],
    distinctKeys: 2,
    duplicateKeys: 0,
    nullKeys: 0,
    emptyKeys: 0,
  };
  return {
    left: side,
    right: { ...side },
    fanOut: blocked ? 2 : 1,
    maxMatchesPerKey: blocked ? 4 : 1,
    outputRows: blocked ? 4 : 2,
    leftRows: 2,
    guard: {
      blocked,
      maxRatio: 1.5,
      fanOut: blocked ? 2 : 1,
      manyToMany: blocked,
      reasons: blocked ? ["The fan-out ratio is 2. The limit is 1.5.", "A key matches many rows on both sides."] : [],
    },
  };
}

describe("MergeQualityPanel", () => {
  it("shows the fan-out warning before a save", () => {
    const markup = renderToStaticMarkup(createElement(MergeQualityPanel, { quality: quality(true) }));
    expect(markup).toContain("The fan-out ratio is 2. The limit is 1.5.");
    expect(markup).toContain("A key matches many rows on both sides.");
    expect(markup).toContain("Save waits until you agree.");
    expect(markup).toContain('role="status"');
  });

  it("omits the warning when the guard does not block", () => {
    const markup = renderToStaticMarkup(createElement(MergeQualityPanel, { quality: quality(false) }));
    expect(markup).toContain("A 100% · B 100%");
    expect(markup).not.toContain("Save waits until you agree.");
    expect(markup).not.toContain('role="status"');
  });
});
