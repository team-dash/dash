import type { MergeQuality } from "@dash/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DatasetBuilder, type BuilderPreview } from "./dataset-builder.tsx";
import { initialBuilderState } from "~/lib/dataset-build.ts";

function quality(blocked: boolean): MergeQuality {
  const side = {
    rows: 2,
    matchedRows: 2,
    matchPercent: 100 as number | null,
    unmatchedRows: 0,
    unmatchedKeys: [] as string[],
    distinctKeys: 1,
    duplicateKeys: 0,
    nullKeys: 0,
    emptyKeys: 0,
  };
  return {
    left: side,
    right: { ...side },
    fanOut: blocked ? 2 : 1,
    maxMatchesPerKey: 1,
    outputRows: 2,
    leftRows: 2,
    guard: {
      blocked,
      maxRatio: 1.5,
      fanOut: blocked ? 2 : 1,
      manyToMany: false,
      reasons: blocked ? ["The fan-out ratio is 2. The limit is 1.5."] : [],
    },
  };
}

function preview(blocked: boolean): BuilderPreview {
  return {
    columns: [{ name: "email", type: "string", nullable: false }],
    rows: [{ email: "a@x" }],
    rowCount: 4,
    quality: quality(blocked),
  };
}

function markup(acknowledge: boolean) {
  const state = initialBuilderState();
  state.name = "People";
  state.sources = [
    { alias: "a", dataSourceId: "pg", resource: "customers", columns: ["email"] },
    { alias: "b", dataSourceId: "bq", resource: "orders", columns: ["email"] },
  ];
  const step = state.steps[0];
  if (!step || step.op !== "join") throw new Error("expected a join");
  state.steps = [{ ...step, keys: [{ left: "email", right: "email" }] }];
  state.acknowledge = acknowledge;
  return renderToStaticMarkup(
    createElement(DatasetBuilder, {
      state,
      dataSources: [
        { id: "pg", name: "Fernway", kind: "postgres" },
        { id: "bq", name: "Marketing", kind: "bigquery" },
      ],
      resourcesBySource: {
        pg: [{ id: "customers", label: "customers" }],
        bq: [{ id: "orders", label: "orders" }],
      },
      pendingAliases: [],
      suggestions: [[{ left: "email", right: "email", score: 0.94, keyCoercion: "strict", reasons: ["same name"] }]],
      preview: preview(true),
      busy: null,
      canSave: true,
      onChange: () => undefined,
      onName: () => undefined,
      onAcknowledge: () => undefined,
      onOverwrite: () => undefined,
      onPreview: () => undefined,
      onSave: () => undefined,
    }),
  );
}

function saveButton(html: string): string {
  return html.match(/<button[^>]*>Save dataset<\/button>/)?.[0] ?? "";
}

describe("DatasetBuilder", () => {
  it("shows suggested keys, the preview, and the fan-out guard", () => {
    const html = markup(false);
    expect(html).toContain("Suggested keys");
    expect(html).toContain("email = email · 0.94");
    expect(html).toContain("Merge quality");
    expect(html).toContain("The fan-out ratio is 2. The limit is 1.5.");
    expect(html).toContain("Save waits until you agree.");
    expect(html).toContain("I agree to save this merge.");
    expect(html).toContain("1 of 4 rows");
    expect(saveButton(html)).toContain("disabled");
  });

  it("keeps save available after the user agrees", () => {
    const html = markup(true);
    expect(saveButton(html)).not.toContain("disabled");
  });
});
