// @vitest-environment happy-dom

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DevSeedPanel, seedTargetOptions } from "./dev-seed-panel.tsx";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children?: unknown }) => children ?? null,
}));

vi.mock("./WorkspaceProvider", () => ({
  useWorkspace: () => ({
    workspace: { id: "personal:ada", name: "Ada", role: "owner", canManage: true },
    workspaceApi: async (path: string, init?: RequestInit) => {
      const response = await fetch(path, init);
      return response.json();
    },
  }),
}));

describe("seedTargetOptions", () => {
  it("offers All sources and one entry for each seedable source", () => {
    const options = seedTargetOptions([
      { id: "pg", name: "Warehouse", kind: "postgres", status: "target" },
      { id: "sql", name: "HeatWave", kind: "mysql", status: "unused" },
      { id: "ora", name: "Oracle", kind: "oracle", status: "unused" },
      { id: "graph", name: "Graph", kind: "neo4j", status: "unused" },
      { id: "stripe", name: "Billing", kind: "stripe", status: "unsupported" },
      { id: "app", name: "App", kind: "mongodb", status: "refused" },
    ]);
    expect(options.map((option) => [option.value, option.label])).toEqual([
      ["", "All sources"],
      ["pg", "Warehouse"],
      ["sql", "HeatWave"],
      ["ora", "Oracle"],
      ["graph", "Graph"],
    ]);
    expect(options[0]?.description).toBe("Dash picks a source for each domain.");
  });
});

describe("Receives column", () => {
  it("shows the best-fit domain and the note for that source", async () => {
    const mounted = await mount({
      ...planBody,
      plan: {
        ...planBody.plan,
        sources: [
          { id: "pg", name: "Warehouse", kind: "postgres", status: "target", reason: null, domains: ["app", "billing"] },
          { id: "ora", name: "Ledger", kind: "oracle", status: "target", reason: "This is the best fit for this kind.", domains: ["app"] },
          { id: "sql", name: "HeatWave", kind: "mysql", status: "target", reason: null, domains: ["crm"] },
        ],
      },
    });
    const rows = [...document.querySelectorAll("tbody tr")].map((row) => row.textContent ?? "");
    const ledger = rows.find((text) => text.includes("Ledger"));
    expect(ledger).toContain("Product database");
    expect(ledger).toContain("This is the best fit for this kind.");
    expect(rows.find((text) => text.includes("Warehouse"))).toContain("Product database, Billing");
    expect(rows.find((text) => text.includes("HeatWave"))).toContain("Sales CRM");
    await act(async () => {
      mounted.root.unmount();
    });
  });
});

const planBody = {
  plan: {
    planId: "plan-1",
    size: "standard",
    assignments: [
      { domain: "app", label: "Product database", sourceId: "pg", sourceName: "Warehouse A", kind: "postgres", namespace: "fernway_app" },
    ],
    sources: [
      { id: "pg", name: "Warehouse A", kind: "postgres", status: "target", reason: null, domains: ["app"] },
      { id: "mongo", name: "Support", kind: "mongodb", status: "target", reason: null, domains: ["support"] },
    ],
  },
  state: {
    status: "idle",
    action: null,
    phase: null,
    size: null,
    asOf: null,
    finishedAt: null,
    error: null,
    steps: [],
    workspaceId: null,
    dashboards: [],
    hasSeedData: true,
  },
  erase: {
    targets: [
      { sourceId: "pg", sourceName: "Warehouse A", domain: "app", label: "Product database", namespace: "fernway_app" },
      { sourceId: "mongo", sourceName: "Support", domain: "support", label: "Customer support", namespace: "support_*" },
    ],
    kept: [{ label: "Billing", ownerName: "Warehouse old" }],
  },
};

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

function buttonByText(text: string): HTMLButtonElement {
  const button = [...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === text);
  if (!(button instanceof HTMLButtonElement)) throw new Error(`No button ${text}`);
  return button;
}

async function mount(body: unknown): Promise<{ root: Root; host: HTMLDivElement }> {
  vi.stubGlobal("fetch", vi.fn(async () => json(body)));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client }, createElement(DevSeedPanel)));
  });
  await expect.poll(() => document.body.textContent ?? "").toContain("Sample company data");
  return { root, host };
}

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("Start fresh confirmation", () => {
  it("names the sources and domains, and says the erase cannot be undone", async () => {
    const mounted = await mount(planBody);
    await act(async () => {
      buttonByText("Start fresh").click();
    });
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("You cannot undo this");
    expect(dialog?.textContent).toContain("Warehouse A");
    expect(dialog?.textContent).toContain("Product database");
    expect(dialog?.textContent).toContain("Support");
    expect(dialog?.textContent).toContain("Customer support");
    expect(dialog?.textContent).toContain("Other tables stay");
    expect(dialog?.textContent).toContain("Another source owns the same database");
    expect(dialog?.textContent).toContain("Billing");
    expect(dialog?.textContent).toContain("Warehouse old");
    await act(async () => {
      buttonByText("Cancel").click();
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => {
      mounted.root.unmount();
    });
  });

  it("shows the erase phase and the seed phase", async () => {
    const mounted = await mount({
      ...planBody,
      state: {
        ...planBody.state,
        status: "running",
        action: "fresh",
        phase: "seeding",
        steps: [
          {
            domain: "app",
            label: "Product database",
            sourceId: "pg",
            sourceName: "Warehouse A",
            namespace: "fernway_app",
            status: "done",
            rows: 0,
            error: null,
            phase: "erase",
          },
          {
            domain: "app",
            label: "Product database",
            sourceId: "pg",
            sourceName: "Warehouse A",
            namespace: "fernway_app",
            status: "running",
            rows: 1200,
            error: null,
            phase: "seed",
          },
        ],
      },
    });
    expect(document.body.textContent).toContain("Seed phase in progress");
    expect(document.body.textContent).toContain("Erase");
    expect(document.body.textContent).toContain("Seed");
    expect(document.body.textContent).toMatch(/1,200|1200/);
    await act(async () => {
      mounted.root.unmount();
    });
  });
});
