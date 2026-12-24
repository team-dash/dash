import type { DatasetPage, DatasetRecord, MergeQuality, PublicUser } from "@dash/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AccessForm, AUTO_REFRESH_HELPER, AUTO_REFRESH_LABEL, RefreshSettingsForm } from "./dataset-access.tsx";
import {
  DatasetDetail,
  DatasetList,
  type DatasetAccessState,
  type DatasetPreviewState,
  type DatasetRefreshState,
} from "./DatasetsView.tsx";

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
    visibility: { kind: "workspace", userIds: [] },
    canManage: false,
    autoRefreshOnSourceUpdate: false,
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

function detail(patch: {
  dataset?: DatasetRecord;
  offset?: number;
  preview: DatasetPreviewState;
  workspaceId?: string;
  access?: DatasetAccessState;
  refresh?: DatasetRefreshState;
}): string {
  return html(
    createElement(DatasetDetail, {
      dataset: patch.dataset ?? dataset(),
      backLink: createElement("a", { href: "/datasets" }, "All datasets"),
      offset: patch.offset ?? 0,
      onOffset: () => undefined,
      onRetry: () => undefined,
      preview: patch.preview,
      ...(patch.workspaceId ? { workspaceId: patch.workspaceId } : {}),
      ...(patch.access ? { access: patch.access } : {}),
      ...(patch.refresh ? { refresh: patch.refresh } : {}),
    }),
  );
}

const members: PublicUser[] = [
  { id: "ada", name: "Ada", email: "ada@example.com", role: "admin", createdAt: "2026-01-01T00:00:00.000Z" },
  { id: "bea", name: "Bea", email: "bea@example.com", role: "member", createdAt: "2026-01-01T00:00:00.000Z" },
  { id: "cy", name: "Cy", email: "cy@example.com", role: "member", createdAt: "2026-01-01T00:00:00.000Z" },
];

function blockedQuality(): MergeQuality {
  const side = {
    rows: 6,
    matchedRows: 3,
    matchPercent: 50 as number | null,
    unmatchedRows: 1,
    unmatchedKeys: ["k9"],
    distinctKeys: 5,
    duplicateKeys: 2,
    nullKeys: 3,
    emptyKeys: 4,
  };
  return {
    left: side,
    right: {
      ...side,
      rows: 1,
      matchedRows: 1,
      matchPercent: 100,
      unmatchedRows: 0,
      unmatchedKeys: [],
      distinctKeys: 1,
      duplicateKeys: 0,
      nullKeys: 0,
      emptyKeys: 1,
    },
    fanOut: 2,
    maxMatchesPerKey: 4,
    outputRows: 12,
    leftRows: 6,
    guard: {
      blocked: true,
      maxRatio: 1.5,
      fanOut: 2,
      manyToMany: false,
      reasons: ["The fan-out ratio is 2. The limit is 1.5."],
    },
  };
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
    expect(markup).not.toContain("dataset-row-");
  });

  it("shows each dataset as a row with its details, the newest first", () => {
    const older = dataset({ rowCount: 1200, name: "Late-Stage Sales Opportunities with Support SLA Breaches" });
    const newer = dataset({
      id: "ds2",
      name: "Partial tickets",
      truncated: true,
      rowCount: 1,
      schema: [{ name: "id", type: "text", nullable: false }],
      createdAt: "2026-05-01T12:00:00.000Z",
      createdBy: "gone",
      workspaceId: "shared:finance",
      visibility: { kind: "organization", userIds: [] },
    });
    const markup = html(
      createElement(DatasetList, {
        datasets: [older, newer],
        workspaceId: "personal:ada",
        members,
        renderLink: link,
      }),
    );
    expect(markup.indexOf("dataset-row-ds2")).toBeLessThan(markup.indexOf("dataset-row-ds1"));
    expect(markup).toContain('href="/datasets?dataset=ds1"');
    expect(markup).toContain('href="/datasets?dataset=ds2"');
    expect(markup).toContain("Late-Stage Sales Opportunities with Support SLA Breaches");
    expect(markup).toContain("Finance warehouse (postgres) and Support store (mongodb)");
    expect(markup).toContain("1,200 rows · 2 columns");
    expect(markup).toContain("1 row · 1 column");
    expect(markup).toContain("Ada · ");
    expect(markup).toContain("A removed person · ");
    expect(markup).toContain('dateTime="2026-04-01T12:00:00.000Z"');
    expect(markup).toContain(">partial<");
    expect(markup).toContain(">organization<");
    expect(markup.match(/>shared with you</g)).toHaveLength(1);
    expect(markup).not.toContain(">merged<");
    expect(markup).not.toContain("Join finance revenue");
  });

  it("shows only the date until the members load", () => {
    const markup = html(createElement(DatasetList, { datasets: [dataset()], renderLink: link }));
    expect(markup).toContain('dateTime="2026-04-01T12:00:00.000Z"');
    expect(markup).not.toContain("Ada");
    expect(markup).not.toContain("A removed person");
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

  it("lists every source and the steps of a plan", () => {
    const plan = dataset({
      provenance: {
        ...dataset().provenance,
        spec: {
          version: 2,
          sources: [
            { alias: "finance", dataSourceId: "l", resource: "mart_revenue" },
            { alias: "support", dataSourceId: "r", resource: "tickets" },
            { alias: "sales", dataSourceId: "s", resource: "deals" },
          ],
          steps: [
            {
              op: "union",
              inputs: ["finance", "support", "sales"],
              provenance: "_source",
              dedupe: "all",
            },
          ],
          outputSchema: dataset().schema,
        },
        sources: [
          { role: "finance", dataSourceId: "l", name: "Finance warehouse", kind: "postgres", resource: "mart_revenue" },
          { role: "support", dataSourceId: "r", name: "Support store", kind: "mongodb", resource: "tickets" },
          { role: "sales", dataSourceId: "s", name: "Sales", kind: "mysql", resource: "deals" },
        ],
      },
    });
    const markup = detail({ dataset: plan, preview: { status: "loading" } });
    const list = html(createElement(DatasetList, { datasets: [plan], renderLink: link }));
    expect(list).toContain("Finance warehouse (postgres), Support store (mongodb), and Sales (mysql)");
    expect(markup).toContain("Step 1 stacks finance, support, sales.");
    expect(markup).toContain(">sales<");
  });

  it("shows merge quality next to the preview when the dataset has it", () => {
    const plain = detail({ preview: { status: "loading" } });
    expect(plain).not.toContain("Merge quality");
    const markup = detail({
      dataset: dataset({ quality: blockedQuality() }),
      preview: { status: "ready", page: page() },
    });
    expect(markup).toContain('aria-label="Merge quality"');
    expect(markup).toContain("A 50% · B 100%");
    expect(markup).toContain("A 1 · B 0");
    expect(markup).toContain("A 2 · B 0");
    expect(markup).toContain("A 3 · B 0");
    expect(markup).toContain("A 4 · B 1");
    expect(markup).toContain("A 5 keys, 6 rows · B 1 key, 1 row");
    expect(markup).toContain("k9");
    expect(markup).toContain("The fan-out ratio is 2. The limit is 1.5.");
    expect(markup).not.toContain("Save waits until you agree.");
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

  it("tells a reader who can see a shared dataset and hides the access controls", () => {
    const shared = dataset({
      workspaceId: "shared:finance",
      visibility: { kind: "people", userIds: ["bea"] },
    });
    const markup = detail({
      dataset: shared,
      preview: { status: "loading" },
      workspaceId: "personal:bea",
      access: { members, saving: false, onSave: () => undefined },
    });
    expect(markup).toContain(">specific people<");
    expect(markup).toContain(">shared with you<");
    expect(markup).toContain("Only Ada, Bea, and the workspace managers can see this dataset.");
    expect(markup).not.toContain("Change access");
    expect(markup).not.toContain("Save access");
  });

  it("shows the auto refresh label and helper text to a person who can manage the dataset", () => {
    const own = dataset({ canManage: true });
    const closed = detail({
      dataset: own,
      preview: { status: "loading" },
      workspaceId: "personal:ada",
      access: { members, saving: false, onSave: () => undefined },
      refresh: { saving: false, onSave: () => undefined },
    });
    expect(closed).toMatch(/<button[^>]*aria-expanded="false"[^>]*>.*Refresh settings/);
    expect(closed).not.toContain("Automatically refresh when source data updates");
  });

  it("offers a closed access form to a person who can manage the dataset", () => {
    const own = dataset({ canManage: true });
    const markup = detail({
      dataset: own,
      preview: { status: "loading" },
      workspaceId: "personal:ada",
      access: { members, saving: false, onSave: () => undefined },
    });
    expect(markup).not.toContain(">shared with you<");
    expect(markup).toMatch(/<button[^>]*aria-expanded="false"[^>]*>.*Change access/);
    expect(markup).not.toContain("Save access");
  });
});

describe("Dataset refresh settings", () => {
  it("uses the required label and helper text", () => {
    const own = dataset({ canManage: true, autoRefreshOnSourceUpdate: false });
    const markup = html(
      createElement(RefreshSettingsForm, {
        id: "refresh",
        dataset: own,
        refresh: { saving: false, onSave: () => undefined },
      }),
    );
    expect(markup).toContain(AUTO_REFRESH_LABEL);
    expect(markup).toContain(AUTO_REFRESH_HELPER);
    expect(markup).toMatch(/<button[^>]*role="switch"[^>]*aria-checked="false"/);
    expect(markup).toContain(">Off<");
    expect(markup).not.toContain('type="checkbox"');
    expect(AUTO_REFRESH_LABEL).toBe("Automatically refresh when source data updates");
    expect(AUTO_REFRESH_HELPER).toBe(
      "When enabled, this dataset automatically updates whenever its underlying data sources refresh. When disabled, the dataset retains its current data until manually refreshed or refreshed through its own configured schedule.",
    );
  });

  it("shows the On state when auto refresh is on", () => {
    const own = dataset({ canManage: true, autoRefreshOnSourceUpdate: true });
    const markup = html(
      createElement(RefreshSettingsForm, {
        id: "refresh",
        dataset: own,
        refresh: { saving: false, onSave: () => undefined },
      }),
    );
    expect(markup).toMatch(/<button[^>]*role="switch"[^>]*aria-checked="true"/);
    expect(markup).toContain(">On<");
  });
});

describe("Dataset access form", () => {
  it("lists the people other than the creator and shows a failed save", () => {
    const own = dataset({ canManage: true, visibility: { kind: "people", userIds: ["bea"] } });
    const markup = html(
      createElement(AccessForm, {
        id: "access",
        dataset: own,
        access: { members, saving: false, error: "Editor access required", onSave: () => undefined },
      }),
    );
    expect(markup).toContain("Save access");
    expect(markup).toContain("Specific people");
    expect(markup).toMatch(/<input type="checkbox" checked=""\/><span>Bea /);
    expect(markup).toMatch(/<input type="checkbox"\/><span>Cy /);
    expect(markup).not.toContain("ada@example.com");
    expect(markup).toContain("Editor access required");
  });
});
