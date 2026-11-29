// @vitest-environment happy-dom

import type { DatasetRecord } from "@dash/core";
import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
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
    ...patch,
  };
}

const longName = "Late-Stage Sales Opportunities with Support SLA Breaches";

function html(node: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(node);
}

function view(
  patch: Partial<{
    datasets: readonly DatasetRecord[];
    selectedId: string | undefined;
    onSelect: (id: string) => void;
    onClose: () => void;
    offset: number;
    onOffset: (offset: number) => void;
    onRetry: () => void;
    preview: DatasetPreviewState;
  }> = {},
) {
  return createElement(DatasetsView, {
    datasets: [],
    selectedId: undefined,
    onSelect: () => undefined,
    onClose: () => undefined,
    offset: 0,
    onOffset: () => undefined,
    onRetry: () => undefined,
    preview: { status: "loading" },
    ...patch,
  });
}

function tileMarkup(markup: string): string {
  return markup.split('role="dialog"')[0] ?? markup;
}

function tileTexts(markup: string): string[] {
  return [...tileMarkup(markup).matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)]
    .filter((match) => match[1]?.includes("dataset-tile-"))
    .map((match) => (match[2] ?? "").replace(/<[^>]+>/g, "").trim());
}

function dialogMarkup(markup: string): string {
  const parts = markup.split('role="dialog"');
  return parts[1] ?? "";
}

function buttonDisabled(markup: string, label: string): boolean {
  const match = markup.match(new RegExp(`<button[^>]*>${label}</button>`));
  return Boolean(match?.[0].includes("disabled"));
}

function Harness({
  datasets,
  preview = { status: "loading" },
  initialId,
  onSelect,
}: {
  datasets: readonly DatasetRecord[];
  preview?: DatasetPreviewState;
  initialId?: string;
  onSelect?: (id: string) => void;
}) {
  const [selectedId, setSelectedId] = useState(initialId);
  return createElement(DatasetsView, {
    datasets,
    selectedId,
    onSelect: (id: string) => {
      onSelect?.(id);
      setSelectedId(id);
    },
    onClose: () => setSelectedId(undefined),
    offset: 0,
    onOffset: () => undefined,
    onRetry: () => undefined,
    preview,
  });
}

async function mount(node: ReactNode): Promise<{ root: Root; host: HTMLDivElement }> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(node);
  });
  return { root, host };
}

async function unmount(mounted: { root: Root; host: HTMLDivElement }) {
  await act(async () => {
    mounted.root.unmount();
  });
  mounted.host.remove();
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("Datasets tab", () => {
  it("shows an empty list", () => {
    const markup = html(view());
    expect(markup).toContain("No datasets yet.");
    expect(markup).not.toContain('role="tab"');
    expect(markup).not.toContain('role="dialog"');
    expect(markup).not.toContain("dataset-tile-");
  });

  it("renders a name-only tile for each dataset", () => {
    const markup = html(
      view({
        datasets: [
          dataset(),
          dataset({
            id: "ds2",
            name: longName,
            truncated: true,
            rowCount: 19,
          }),
        ],
      }),
    );
    const tiles = tileMarkup(markup);
    expect(tileTexts(markup)).toEqual(["Revenue and tickets", longName]);
    expect(tiles).toContain("line-clamp-4");
    expect(tiles).toContain("break-words");
    expect(tiles).toContain("aspect-square");
    expect(tiles).toContain('type="button"');
    expect(tiles).not.toContain("merged");
    expect(tiles).not.toContain("partial");
    expect(tiles).not.toContain("badge");
    expect(tiles).not.toContain("Finance warehouse");
    expect(tiles).not.toContain("Support store");
    expect(tiles).not.toContain("19 rows");
    expect(tiles).not.toContain("400 rows");
    expect(tiles).not.toContain("Prompt");
    expect(tiles).not.toContain("Provenance");
    expect(markup).not.toContain('role="dialog"');
    expect(markup).not.toContain("The preview is not ready.");
  });

  it("shows provenance, the merged label, and the preview in the dialog", () => {
    const full = dataset();
    const partial = dataset({
      id: "ds2",
      name: "Partial tickets",
      truncated: true,
      rowCount: 3,
      provenance: { ...full.provenance, prompt: null },
    });
    const markup = html(
      view({
        datasets: [full, partial],
        selectedId: "ds2",
      }),
    );
    expect(tileTexts(markup)).toEqual(["Revenue and tickets", "Partial tickets"]);
    expect(tileMarkup(markup)).not.toContain("merged");
    const dialog = dialogMarkup(markup);
    expect(dialog).not.toBe("");
    expect(dialog).toContain(">merged<");
    expect(dialog).toContain(">partial<");
    expect(dialog).toContain("Finance warehouse and Support store");
    expect(dialog).toContain("3 rows");
    expect(dialog).toContain("The merge stopped before the last row.");
    expect(dialog).toContain('dateTime="2026-04-01T12:00:00.000Z"');
    expect(dialog).toContain("No prompt.");
    expect(dialog).toContain(">inner<");
    expect(dialog).toContain("account_id = account_id");
    expect(dialog).toContain(">all<");
    expect(dialog).toContain(">strict<");
    expect(dialog).toContain("Source A");
    expect(dialog).toContain("Source B");
    expect(dialog).toContain("The preview is not ready.");
    const fullOnly = html(view({ datasets: [full], selectedId: "ds1" }));
    expect(dialogMarkup(fullOnly)).not.toContain(">partial<");
    expect(dialogMarkup(fullOnly)).toContain("400 rows");
  });

  it("renders one preview page and the row range in the dialog", () => {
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
    const markup = html(view({ datasets: [dataset()], selectedId: "ds1", preview }));
    const dialog = dialogMarkup(markup);
    const body = dialog.split("<tbody>")[1]?.split("</tbody>")[0] ?? "";
    expect(body.match(/<tr/g)).toHaveLength(2);
    expect(dialog).toContain("Rows 1–2 of 400");
    expect(dialog).toContain(">a1<");
    expect(dialog).toContain(">—<");
    expect(dialog).not.toContain(">a3<");
    expect(dialog).toContain("text-right");
    expect(tileMarkup(markup)).not.toContain("<tbody>");
    expect(buttonDisabled(dialog, "Previous page")).toBe(true);
    expect(buttonDisabled(dialog, "Next page")).toBe(false);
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
      view({
        datasets: [dataset({ rowCount: 51 })],
        selectedId: "ds1",
        offset: 50,
        preview,
      }),
    );
    const dialog = dialogMarkup(markup);
    expect(dialog).toContain("Rows 51–51 of 51");
    expect(buttonDisabled(dialog, "Previous page")).toBe(false);
    expect(buttonDisabled(dialog, "Next page")).toBe(true);
  });

  it("reports a preview failure in the dialog", () => {
    const markup = html(view({ datasets: [dataset()], selectedId: "ds1", preview: { status: "error" } }));
    const dialog = dialogMarkup(markup);
    expect(dialog).toContain("The preview failed. Try the page again.");
    expect(dialog).toContain("Try again");
    expect(dialog).not.toContain("<tbody>");
    expect(tileMarkup(markup)).not.toContain("The preview failed");
  });

  it.each([
    ["click", async (tile: HTMLButtonElement) => tile.click()],
    [
      "Enter",
      async (tile: HTMLButtonElement) => {
        tile.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      },
    ],
    [
      "Space",
      async (tile: HTMLButtonElement) => {
        tile.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
      },
    ],
  ] as const)("opens the provenance dialog from a tile with %s", async (_label, activate) => {
    let opens = 0;
    const mounted = await mount(
      createElement(Harness, {
        datasets: [dataset({ name: longName })],
        onSelect: () => {
          opens += 1;
        },
      }),
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const tile = document.getElementById("dataset-tile-ds1");
    expect(tile?.tagName).toBe("BUTTON");
    expect(tile?.getAttribute("type")).toBe("button");
    expect((tile as HTMLButtonElement).tabIndex).toBeGreaterThanOrEqual(0);
    await act(async () => {
      (tile as HTMLButtonElement).focus();
      await activate(tile as HTMLButtonElement);
    });
    const dialog = document.querySelector('[role="dialog"]');
    expect(opens).toBe(1);
    expect(dialog?.textContent).toContain(longName);
    expect(dialog?.textContent).toContain("merged");
    expect(dialog?.textContent).toContain("Finance warehouse and Support store");
    expect(dialog?.textContent).toContain("400 rows");
    expect(dialog?.textContent).toContain("Prompt");
    expect(dialog?.textContent).toContain("Join finance revenue to support tickets.");
    expect(dialog?.textContent).toContain("Join");
    expect(dialog?.textContent).toContain("Keys");
    expect(dialog?.textContent).toContain("account_id = account_id");
    expect(dialog?.textContent).toContain("Dedupe");
    expect(dialog?.textContent).toContain("Key coercion");
    expect(dialog?.textContent).toContain("Source A");
    expect(dialog?.textContent).toContain("Source B");
    expect(document.getElementById("dataset-tile-ds1")?.textContent).toBe(longName);
    await unmount(mounted);
  });

  it.each(["button", "Escape", "outside"] as const)("closes the dialog with %s and returns focus to the tile", async (method) => {
    const mounted = await mount(createElement(Harness, { datasets: [dataset()], initialId: "ds1" }));
    const tile = document.getElementById("dataset-tile-ds1") as HTMLButtonElement;
    expect(document.activeElement?.id).toBe("dataset-dialog");
    await act(async () => {
      if (method === "button") {
        document.querySelector<HTMLButtonElement>('[aria-label="Close"]')?.click();
      } else if (method === "Escape") {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      } else {
        document.querySelector('[role="dialog"]')?.parentElement?.click();
      }
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(tile);
    expect(document.body.textContent).not.toContain("Prompt");
    expect(document.body.textContent).toContain("Revenue and tickets");
    await unmount(mounted);
  });

  it("keeps the dialog open when the click is inside it", async () => {
    const mounted = await mount(createElement(Harness, { datasets: [dataset()], initialId: "ds1" }));
    await act(async () => {
      document.querySelector<HTMLElement>("#dataset-dialog h2")?.click();
    });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await unmount(mounted);
  });
});
