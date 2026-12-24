// @vitest-environment happy-dom

import type { DatasetRecord } from "@dash/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Route } from "./datasets.tsx";

const fixture = vi.hoisted(() => {
  const record = {
    id: "ds1",
    workspaceId: "personal:ada",
    name: "Late-Stage Sales Opportunities with Support SLA Breaches",
    description: "",
    origin: "merged",
    rowCount: 19,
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
        { role: "a", dataSourceId: "l", name: "Postgres Demo Corp", kind: "postgres", resource: "mart_revenue" },
        { role: "b", dataSourceId: "r", name: "Mongo Demo Corp", kind: "mongodb", resource: "tickets" },
      ],
      createdAt: "2026-04-01T12:00:00.000Z",
    },
    createdAt: "2026-04-01T12:00:00.000Z",
    createdBy: "ada",
    visibility: { kind: "workspace", userIds: [] },
    canManage: false,
    autoRefreshOnSourceUpdate: false,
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
    Link: ({
      to,
      search,
      children,
      ...rest
    }: {
      to: string;
      search?: (previous: Record<string, unknown>) => Record<string, unknown>;
      children?: ReactNode;
    }) => {
      const params = search ? search({}) : {};
      const id = typeof params.dataset === "string" ? params.dataset : "";
      return createElement("a", { ...rest, href: id ? `${to}?dataset=${id}` : to }, children);
    },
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
          limit: 100,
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
  it("shows rows that link to the details page and name the creator", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json({
          members: [{ id: "ada", name: "Ada", email: "ada@example.com", role: "admin", createdAt: "2026-01-01T00:00:00.000Z" }],
        }),
      ),
    );
    const mounted = await mountPage();
    await expect.poll(() => document.getElementById("dataset-meta-ds1")?.textContent ?? "").toContain("Ada · ");
    const row = document.getElementById("dataset-row-ds1");
    const link = row?.querySelector("a");
    expect(link?.getAttribute("href")).toBe("/datasets?dataset=ds1");
    expect(document.getElementById(link?.getAttribute("aria-labelledby") ?? "")?.textContent).toBe(
      fixture.record.name,
    );
    expect(document.getElementById(link?.getAttribute("aria-describedby") ?? "")?.textContent).toContain(
      "19 rows · 2 columns",
    );
    expect(row?.textContent).toContain("Postgres Demo Corp (postgres) and Mongo Demo Corp (mongodb)");
    expect(row?.textContent).not.toContain("merged");
    expect(document.body.textContent).toContain("1 dataset");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => {
      mounted.root.unmount();
    });
    mounted.host.remove();
  });

  it("opens the linked dataset on the details page", async () => {
    fixture.search.dataset = "ds1";
    vi.stubGlobal("fetch", vi.fn(async () => json({ members: [] })));
    const mounted = await mountPage();
    await expect.poll(() => document.body.textContent ?? "").toContain("Join finance revenue to support tickets.");
    expect(document.body.textContent).toContain("All datasets");
    expect(document.body.textContent).toContain("merged");
    expect(document.body.textContent).toContain("Postgres Demo Corp and Mongo Demo Corp");
    expect(document.body.textContent).toContain("Prompt");
    expect(document.body.textContent).toContain("Key coercion");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const back = document.querySelector('a[href="/datasets"]');
    expect(back?.textContent).toContain("All datasets");
    await act(async () => {
      mounted.root.unmount();
    });
    mounted.host.remove();
  });

  it("shows the empty state when the workspace has no datasets", async () => {
    fixture.datasets = [];
    vi.stubGlobal("fetch", vi.fn(async () => json({ members: [] })));
    const mounted = await mountPage();
    await expect.poll(() => document.body.textContent ?? "").toContain("No datasets yet.");
    expect(document.getElementById("dataset-row-ds1")).toBeNull();
    await act(async () => {
      mounted.root.unmount();
    });
    mounted.host.remove();
  });
});
