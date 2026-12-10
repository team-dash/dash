import type { DatasetRecord, PublicUser } from "@dash/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DatasetsView, type DatasetPreviewState } from "./DatasetsView.tsx";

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
    ...patch,
  };
}

function html(node: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(node);
}

function buttonDisabled(markup: string, label: string): boolean {
  const match = markup.match(new RegExp(`<button[^>]*>${label}</button>`));
  return Boolean(match?.[0].includes("disabled"));
}

describe("Datasets tab", () => {
  it("shows an empty list", () => {
    const markup = html(
      createElement(DatasetsView, {
        datasets: [],
        selectedId: undefined,
        onSelect: () => undefined,
        offset: 0,
        onOffset: () => undefined,
        onRetry: () => undefined,
        preview: { status: "loading" },
      }),
    );
    expect(markup).toContain("No datasets yet.");
    expect(markup).not.toContain('role="tab"');
  });

  it("shows a merged label and a partial label for a partial merge", () => {
    const full = dataset();
    const partial = dataset({
      id: "ds2",
      name: "Partial tickets",
      truncated: true,
      rowCount: 3,
      provenance: { ...full.provenance, prompt: null },
    });
    const markup = html(
      createElement(DatasetsView, {
        datasets: [full, partial],
        selectedId: "ds2",
        onSelect: () => undefined,
        offset: 0,
        onOffset: () => undefined,
        onRetry: () => undefined,
        preview: { status: "loading" },
      }),
    );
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
    const fullOnly = html(
      createElement(DatasetsView, {
        datasets: [full],
        selectedId: "ds1",
        onSelect: () => undefined,
        offset: 0,
        onOffset: () => undefined,
        onRetry: () => undefined,
        preview: { status: "loading" },
      }),
    );
    expect(fullOnly).not.toContain(">partial<");
  });

  it("renders one preview page and the row range", () => {
    const preview: DatasetPreviewState = {
      status: "ready",
      page: {
        schema: dataset().schema,
        rows: [
          { account_id: "a1", revenue: 10 },
          { account_id: "a2", revenue: null },
        ],
        offset: 0,
        limit: 50,
        rowCount: 400,
        truncated: false,
      },
    };
    const markup = html(
      createElement(DatasetsView, {
        datasets: [dataset()],
        selectedId: "ds1",
        onSelect: () => undefined,
        offset: 0,
        onOffset: () => undefined,
        onRetry: () => undefined,
        preview,
      }),
    );
    const body = markup.split("<tbody>")[1]?.split("</tbody>")[0] ?? "";
    expect(body.match(/<tr/g)).toHaveLength(2);
    expect(markup).toContain("Rows 1–2 of 400");
    expect(markup).toContain(">a1<");
    expect(markup).toContain(">—<");
    expect(markup).not.toContain(">a3<");
    expect(markup).toContain("text-right");
    expect(buttonDisabled(markup, "Previous page")).toBe(true);
    expect(buttonDisabled(markup, "Next page")).toBe(false);
  });

  it("disables the next page on the last page", () => {
    const preview: DatasetPreviewState = {
      status: "ready",
      page: {
        schema: dataset().schema,
        rows: [{ account_id: "a9", revenue: 9 }],
        offset: 50,
        limit: 50,
        rowCount: 51,
        truncated: false,
      },
    };
    const markup = html(
      createElement(DatasetsView, {
        datasets: [dataset({ rowCount: 51 })],
        selectedId: "ds1",
        onSelect: () => undefined,
        offset: 50,
        onOffset: () => undefined,
        onRetry: () => undefined,
        preview,
      }),
    );
    expect(markup).toContain("Rows 51–51 of 51");
    expect(buttonDisabled(markup, "Previous page")).toBe(false);
    expect(buttonDisabled(markup, "Next page")).toBe(true);
  });

  it("reports a preview failure", () => {
    const markup = html(
      createElement(DatasetsView, {
        datasets: [dataset()],
        selectedId: "ds1",
        onSelect: () => undefined,
        offset: 0,
        onOffset: () => undefined,
        onRetry: () => undefined,
        preview: { status: "error" },
      }),
    );
    expect(markup).toContain("The preview failed. Try the page again.");
    expect(markup).toContain("Try again");
    expect(markup).not.toContain("<tbody>");
  });

  it("tells a reader who can see a shared dataset and hides the access form", () => {
    const shared = dataset({
      workspaceId: "shared:finance",
      visibility: { kind: "people", userIds: ["bea"] },
    });
    const markup = html(
      createElement(DatasetsView, {
        datasets: [shared],
        selectedId: "ds1",
        onSelect: () => undefined,
        offset: 0,
        onOffset: () => undefined,
        onRetry: () => undefined,
        preview: { status: "loading" },
        workspaceId: "personal:bea",
        access: { members, saving: false, onSave: () => undefined },
      }),
    );
    expect(markup).toContain(">specific people<");
    expect(markup).toContain(">shared with you<");
    expect(markup).toContain("Only Ada, Bea, and the workspace managers can see this dataset.");
    expect(markup).not.toContain("Save access");
  });

  it("shows the access form with the people list to a person who can manage the dataset", () => {
    const own = dataset({ canManage: true, visibility: { kind: "people", userIds: ["bea"] } });
    const markup = html(
      createElement(DatasetsView, {
        datasets: [own],
        selectedId: "ds1",
        onSelect: () => undefined,
        offset: 0,
        onOffset: () => undefined,
        onRetry: () => undefined,
        preview: { status: "loading" },
        workspaceId: "personal:ada",
        access: { members, saving: false, error: "Editor access required", onSave: () => undefined },
      }),
    );
    expect(markup).not.toContain(">shared with you<");
    expect(markup).toContain("Save access");
    expect(markup).toContain("Specific people");
    expect(markup).toMatch(/<input type="checkbox" checked=""\/><span>Bea /);
    expect(markup).toMatch(/<input type="checkbox"\/><span>Cy /);
    expect(markup).not.toContain("ada@example.com");
    expect(markup).toContain("Editor access required");
  });
});

const members: PublicUser[] = [
  { id: "ada", name: "Ada", email: "ada@example.com", role: "admin", createdAt: "2026-01-01T00:00:00.000Z" },
  { id: "bea", name: "Bea", email: "bea@example.com", role: "member", createdAt: "2026-01-01T00:00:00.000Z" },
  { id: "cy", name: "Cy", email: "cy@example.com", role: "member", createdAt: "2026-01-01T00:00:00.000Z" },
];
