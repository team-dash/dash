import type { DatasetPage, DatasetRecord } from "@dash/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DatasetDetail, DatasetList, type DatasetPreviewState } from "./DatasetsView.tsx";

function dataset(patch: Partial<DatasetRecord> = {}): DatasetRecord {
  return {
    id: "ds1",
    workspaceId: "personal:ada",
    name: "Revenue and tickets",
    description: "",
    origin: "merged",
    rowCount: 400,
    truncated: false,
    schema: [
      { name: "account_id", type: "text", nullable: false },
      { name: "revenue", type: "numeric", nullable: true },
    ],
    provenance: {
      prompt: "Join finance revenue to support tickets.",
      spec: {
        sourceA: { dataSourceId: "l", resource: "mart_revenue" },
        sourceB: { dataSourceId: "r", resource: "tickets" },
        joinType: "inner",
        keys: [{ left: "account_id", right: "account_id" }],
        columns: [
          { output: "account_id", source: "a", column: "account_id" },
          { output: "revenue", source: "a", column: "revenue" },
        ],
        filters: [],
        dedupe: "all",
        keyCoercion: "strict",
        outputSchema: [
          { name: "account_id", type: "text", nullable: false },
          { name: "revenue", type: "numeric", nullable: true },
        ],
      },
      sources: [
        { role: "a", dataSourceId: "l", name: "Finance warehouse", kind: "postgres", resource: "mart_revenue" },
        { role: "b", dataSourceId: "r", name: "Support store", kind: "mongodb", resource: "tickets" },
      ],
      createdAt: "2026-04-01T12:00:00.000Z",
    },
    createdAt: "2026-04-01T12:00:00.000Z",
    createdBy: "ada",
    ...patch,
  };
}

function html(node: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(node);
}

/** The disabled state of each button with this label. The pager shows above and below the table. */
function buttonsDisabled(markup: string, label: string): boolean[] {
  const buttons = markup.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`, "g")) ?? [];
  return buttons.map((button) => button.includes("disabled"));
}

function link(dataset: DatasetRecord, children: ReactNode) {
  return createElement("a", { href: `/datasets?dataset=${dataset.id}` }, children);
}

function detail(patch: { dataset?: DatasetRecord; offset?: number; preview: DatasetPreviewState }): string {
  return html(
    createElement(DatasetDetail, {
      dataset: patch.dataset ?? dataset(),
      backLink: createElement("a", { href: "/datasets" }, "All datasets"),
      offset: patch.offset ?? 0,
      onOffset: () => undefined,
      onRetry: () => undefined,
      preview: patch.preview,
    }),
  );
}

function page(patch: Partial<DatasetPage> = {}): DatasetPage {
  return {
    schema: dataset().schema,
    rows: [
      { account_id: "a1", revenue: 10 },
      { account_id: "a2", revenue: null },
    ],
    offset: 0,
    limit: 100,
    rowCount: 400,
    truncated: false,
    ...patch,
  };
}

describe("Datasets list", () => {
  it("shows an empty list", () => {
    const markup = html(createElement(DatasetList, { datasets: [], renderLink: link }));
    expect(markup).toContain("No datasets yet.");
    expect(markup).not.toContain("<table");
  });

  it("lists each dataset with a link, its labels, its sources, and its size", () => {
    const full = dataset({ rowCount: 1200 });
    const partial = dataset({ id: "ds2", name: "Partial tickets", truncated: true, rowCount: 3 });
    const markup = html(createElement(DatasetList, { datasets: [full, partial], renderLink: link }));
    const body = markup.split("<tbody>")[1]?.split("</tbody>")[0] ?? "";
    expect(body.match(/<tr/g)).toHaveLength(2);
    expect(markup).toContain('href="/datasets?dataset=ds1"');
    expect(markup).toContain('href="/datasets?dataset=ds2"');
    expect(markup.match(/>merged</g)).toHaveLength(2);
    expect(markup.match(/>partial</g)).toHaveLength(1);
    expect(markup).toContain("Finance warehouse and Support store");
    expect(markup).toContain(">1,200<");
    expect(markup).toContain('dateTime="2026-04-01T12:00:00.000Z"');
  });
});

describe("Dataset details", () => {
  it("shows the provenance and a partial label for a partial merge", () => {
    const partial = dataset({
      truncated: true,
      provenance: { ...dataset().provenance, prompt: null },
    });
    const markup = detail({ dataset: partial, preview: { status: "loading" } });
    expect(markup).toContain("All datasets");
    expect(markup).toContain(">merged<");
    expect(markup).toContain(">partial<");
    expect(markup).toContain("Finance warehouse");
    expect(markup).toContain("Support store");
    expect(markup).toContain("The merge stopped before the last row.");
    expect(markup).toContain('dateTime="2026-04-01T12:00:00.000Z"');
    expect(markup).toContain("No prompt.");
    expect(markup).toContain(">inner<");
    expect(markup).toContain("account_id = account_id");
    expect(markup).toContain("Source A");
    expect(markup).toContain("Source B");
    expect(detail({ preview: { status: "loading" } })).not.toContain(">partial<");
  });

  it("hides the schema until the person opens it", () => {
    const markup = detail({ preview: { status: "ready", page: page() } });
    expect(markup).toMatch(/<button[^>]*aria-expanded="false"[^>]*>.*Show schema/);
    expect(markup).not.toContain('aria-label="Schema"');
    expect(markup).not.toContain(">numeric<");
  });

  it("renders one page of rows, the row numbers, and the row range", () => {
    const markup = detail({ preview: { status: "ready", page: page() } });
    const body = markup.split("<tbody>")[1]?.split("</tbody>")[0] ?? "";
    expect(body.match(/<tr/g)).toHaveLength(2);
    expect(markup).toContain("Rows 1–2 of 400");
    expect(markup).toContain("Page 1 of 4");
    expect(body).toContain(">1<");
    expect(body).toContain(">2<");
    expect(markup).toContain(">a1<");
    expect(markup).toContain(">—<");
    expect(markup).toContain("text-right");
    expect(buttonsDisabled(markup, "First page")).toEqual([true, true]);
    expect(buttonsDisabled(markup, "Previous page")).toEqual([true, true]);
    expect(buttonsDisabled(markup, "Next page")).toEqual([false, false]);
    expect(buttonsDisabled(markup, "Last page")).toEqual([false, false]);
  });

  it("disables the next page on the last page", () => {
    const markup = detail({
      dataset: dataset({ rowCount: 101 }),
      offset: 100,
      preview: {
        status: "ready",
        page: page({ rows: [{ account_id: "a9", revenue: 9 }], offset: 100, rowCount: 101 }),
      },
    });
    expect(markup).toContain("Rows 101–101 of 101");
    expect(markup).toContain("Page 2 of 2");
    expect(markup).toContain(">101<");
    expect(buttonsDisabled(markup, "Previous page")).toEqual([false, false]);
    expect(buttonsDisabled(markup, "Next page")).toEqual([true, true]);
    expect(buttonsDisabled(markup, "Last page")).toEqual([true, true]);
  });

  it("keeps the last page while the next page loads", () => {
    const markup = detail({ offset: 100, preview: { status: "loading", page: page() } });
    expect(markup).toContain(">a1<");
    expect(markup).toContain("Rows 1–2 of 400");
    expect(markup).toContain('aria-busy="true"');
    expect(markup).not.toContain("The rows are not ready.");
    expect(buttonsDisabled(markup, "Next page")).toEqual([true, true]);
  });

  it("reports a failure to load the rows", () => {
    const markup = detail({ preview: { status: "error" } });
    expect(markup).toContain("The rows did not load. Try again.");
    expect(markup).toContain("Try again");
    expect(markup).not.toContain("<tbody>");
  });
});
