// @vitest-environment happy-dom

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AUTO_REFRESH_HELPER, AUTO_REFRESH_LABEL } from "~/components/dataset-access";
import { Route } from "./refresh.tsx";

const fixture = vi.hoisted(() => ({
  canWrite: true,
  executionAllowed: false,
  role: "owner" as "owner" | "viewer",
}));

vi.mock("~/components/WorkspaceProvider", () => ({
  useWorkspace: () => ({
    workspace: { id: "personal:ada", name: "Ada", role: fixture.role, canManage: fixture.role !== "viewer" },
    workspaceApi: async () => ({}),
  }),
}));

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function pageBody() {
  return {
    ok: true,
    executionAllowed: fixture.executionAllowed,
    canWrite: fixture.canWrite,
    workspaceRole: fixture.role,
    credentials: [
      {
        id: "cred-1",
        name: "Warehouse agent",
        kind: "agent",
        role: "data_management",
        lastUsedAt: "2026-04-01T12:00:00.000Z",
        expiresAt: null,
        revokedAt: null,
        state: "active",
      },
    ],
    sources: [
      {
        id: "src-1",
        name: "Postgres Demo Corp",
        kind: "postgres",
        canEdit: fixture.canWrite,
        schema: { schemaHash: "abc", previousHash: "zzz", changed: true },
        dependents: { datasets: [{ id: "ds1", name: "Joined" }], charts: [], dashboards: [] },
        job: { id: "job-1", status: "failed", trigger: "manual", errorCode: "schema_drift" },
        lastRefreshAt: null,
        recentFailures: [{ code: "schema_drift", createdAt: "2026-04-01T12:00:00.000Z", jobId: "job-1" }],
      },
    ],
    datasets: [
      {
        id: "ds1",
        name: "Joined",
        createdBy: "ada",
        canEdit: fixture.canWrite,
        autoRefreshOnSourceUpdate: false,
        schedule: {
          kind: "daily",
          timezone: "UTC",
          cron: "0 6 * * *",
          enabled: true,
          intervalMinutes: null,
          nextRunAt: "2026-04-02T06:00:00.000Z",
          lastRunAt: "2026-04-01T06:00:00.000Z",
        },
        lastRefreshAt: "2026-04-01T06:00:00.000Z",
        nextRefreshAt: "2026-04-02T06:00:00.000Z",
        job: { id: "job-2", status: "queued", trigger: "schedule", errorCode: null },
        schema: { schemaHash: "def", previousHash: "def", changed: false },
        dependents: { datasets: [], charts: [{ id: "ch1", name: "Revenue" }], dashboards: [{ id: "db1", name: "Sales" }] },
        recentFailures: [],
      },
    ],
    audit: {
      rows: [
        {
          id: "a1",
          actorUserId: "ada",
          credentialId: null,
          action: "set_refresh_schedule",
          targetKind: "dataset",
          targetId: "ds1",
          result: "ok",
          code: null,
          createdAt: "2026-04-01T12:00:00.000Z",
        },
      ],
      page: 1,
      pageSize: 20,
      total: 1,
    },
  };
}

async function mountPage(): Promise<{ root: Root; host: HTMLDivElement }> {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const Page = Route.options.component as ComponentType | undefined;
  if (!Page) throw new Error("The refresh route has no page.");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client }, createElement(Page)));
  });
  return { root, host };
}

afterEach(() => {
  fixture.canWrite = true;
  fixture.executionAllowed = false;
  fixture.role = "owner";
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("Refresh page", () => {
  it("shows the switch, the auto-refresh label, and a refresh_disabled error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init?: RequestInit) => {
        if (String(path).includes("/api/refresh/page")) return json(pageBody());
        if (String(path).includes("/api/refresh/trigger-dataset") && init?.method === "POST") {
          return json({ ok: false, code: "refresh_disabled", message: "Refresh execution is off." }, 400);
        }
        return json({ ok: true });
      }),
    );
    const mounted = await mountPage();
    await expect.poll(() => document.body.textContent ?? "").toContain("Refresh execution is off.");
    expect(document.body.textContent).toContain(AUTO_REFRESH_LABEL);
    expect(document.body.textContent).toContain(AUTO_REFRESH_HELPER);
    expect(document.body.textContent).toContain("Warehouse agent");
    expect(document.body.textContent).toContain("Data Management");
    expect(document.body.textContent).toContain("Schema drift");
    expect(document.body.textContent).toContain("schema_drift");
    expect(document.body.textContent).toContain("daily · UTC");
    expect(document.querySelector('[aria-label="Refresh dataset Joined"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="Revoke Warehouse agent"]')).toBeTruthy();
    expect(document.querySelector('[aria-labelledby="auto-refresh-ds1-label"]')).toBeTruthy();
    expect(document.body.textContent).toContain("refresh_disabled");
    const refresh = [...document.querySelectorAll("button")].find((button) => button.textContent === "Refresh dataset");
    expect(refresh?.disabled).toBe(true);
    await act(async () => {
      mounted.root.unmount();
    });
    mounted.host.remove();
  });

  it("hides write controls for a read-only role", async () => {
    fixture.canWrite = false;
    fixture.role = "viewer";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json(pageBody())),
    );
    const mounted = await mountPage();
    await expect.poll(() => document.body.textContent ?? "").toContain("This page is read-only for your role.");
    expect([...document.querySelectorAll("button")].some((button) => button.textContent === "Refresh dataset")).toBe(false);
    expect([...document.querySelectorAll("button")].some((button) => button.textContent === "Save schedule")).toBe(false);
    expect([...document.querySelectorAll("button")].some((button) => button.textContent === "Revoke")).toBe(false);
    const toggle = document.querySelector('[role="switch"]') as HTMLButtonElement | null;
    expect(toggle?.disabled).toBe(true);
    await act(async () => {
      mounted.root.unmount();
    });
    mounted.host.remove();
  });
});
