// @vitest-environment happy-dom

import type { DatasetRecord } from "@dash/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Route } from "./datasets.tsx";

const fixture = vi.hoisted(() => {
  const record = {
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
  } as DatasetRecord;
  return {
    record,
    search: { dataset: undefined as string | undefined },
    datasets: [record] as DatasetRecord[],
  };
});

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useSearch: () => ({ dataset: fixture.search.dataset }),
  };
});

vi.mock("~/components/WorkspaceProvider", () => ({
  useWorkspace: () => ({
    workspace: { id: "personal:ada", name: "Ada", role: "editor" },
    workspaceApi: async (path: string) => {
      if (path.includes("/rows")) {
        return {
          schema: fixture.record.schema,
          rows: [{ account_id: "a1", revenue: 10 }],
          offset: 0,
          limit: 50,
          rowCount: fixture.record.rowCount,
          truncated: false,
        };
      }
      return { datasets: fixture.datasets };
    },
  }),
}));

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function preferenceText(): string {
  const heading = [...document.querySelectorAll("h2")].find((node) => node.textContent === "Preferred provider");
  return heading?.closest("section")?.textContent ?? "";
}

async function mountPage(): Promise<{ root: Root; host: HTMLDivElement }> {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const Page = Route.options.component as ComponentType | undefined;
  if (!Page) throw new Error("The datasets route has no page.");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client }, createElement(Page)));
  });
  return { root, host };
}

afterEach(() => {
  fixture.search.dataset = undefined;
  fixture.datasets = [fixture.record];
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("Datasets page", () => {
  it("keeps the preferred provider section when a tile opens and closes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/export-preference")) {
          return json({ preferences: { providerId: null, providerLabel: null, autoExport: false } });
        }
        if (url.includes("/api/data-sources")) return json({ dataSources: [] });
        return json({ error: { message: url } }, 404);
      }),
    );
    const mounted = await mountPage();
    await expect.poll(() => document.body.textContent ?? "").toContain("Save preference");
    const before = preferenceText();
    expect(before).toContain("Preferred provider");
    expect(before).toContain("Export uses this data source unless you name another one.");
    expect(before).toContain("Save preference");
    expect(document.querySelector('[aria-label="Preferred provider"]')).not.toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.getElementById("dataset-tile-ds1")?.textContent).toBe("Revenue and tickets");

    await act(async () => {
      document.getElementById("dataset-tile-ds1")?.click();
    });
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Join finance revenue to support tickets.");
    expect(preferenceText()).toBe(before);

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[aria-label="Close"]')?.click();
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(preferenceText()).toBe(before);
    expect(document.querySelector('[aria-label="Preferred provider"]')).not.toBeNull();
    await act(async () => {
      mounted.root.unmount();
    });
    mounted.host.remove();
  });

  it("opens the linked dataset and still shows the preferred provider", async () => {
    fixture.search.dataset = "ds1";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/export-preference")) {
          return json({ preferences: { providerId: "src-1", providerLabel: "Warehouse", autoExport: false } });
        }
        if (url.includes("/api/data-sources")) {
          return json({
            dataSources: [{ id: "src-1", name: "Warehouse", kind: "postgres" }],
          });
        }
        return json({ error: { message: url } }, 404);
      }),
    );
    const mounted = await mountPage();
    await expect.poll(() => document.body.textContent ?? "").toContain("Save preference");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Prompt");
    expect(preferenceText()).toContain("Preferred provider");
    expect(preferenceText()).toContain("Save preference");
    await act(async () => {
      mounted.root.unmount();
    });
    mounted.host.remove();
  });

  it("shows the empty state and the preferred provider together", async () => {
    fixture.datasets = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/export-preference")) {
          return json({ preferences: { providerId: null, providerLabel: null, autoExport: false } });
        }
        if (url.includes("/api/data-sources")) return json({ dataSources: [] });
        return json({ error: { message: url } }, 404);
      }),
    );
    const mounted = await mountPage();
    await expect.poll(() => document.body.textContent ?? "").toContain("No datasets yet.");
    expect(document.body.textContent).toContain("Save preference");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => {
      mounted.root.unmount();
    });
    mounted.host.remove();
  });
});
