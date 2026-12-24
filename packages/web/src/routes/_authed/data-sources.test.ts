// @vitest-environment happy-dom

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type { DataSourceRecord } from "@dash/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Route } from "./data-sources.tsx";

const mysqlSource: DataSourceRecord = {
  id: "mysql-1",
  name: "Analytics warehouse",
  kind: "mysql",
  description: "Orders",
  summary: {
    host: "db.example",
    port: 3306,
    database: "analytics",
    user: "reader",
    ssl: true,
    customCa: true,
    acceptSelfSigned: false,
  },
  createdAt: "2026-04-01T12:00:00.000Z",
  updatedAt: "2026-04-01T12:00:00.000Z",
  createdBy: "ada",
};

vi.mock("~/components/WorkspaceProvider", () => ({
  useWorkspace: () => ({
    workspace: { id: "personal:ada", name: "Ada", role: "admin" },
    workspaceApi: async (path: string) => {
      if (path.includes("/api/data-sources")) {
        return { dataSources: [mysqlSource] };
      }
      return { dashboards: [] };
    },
  }),
}));

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

async function mountPage(): Promise<{ root: Root; host: HTMLDivElement }> {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/auth/me")) {
        return json({
          user: { id: "ada", email: "ada@example.com", name: "Ada", role: "admin" },
        });
      }
      if (url.includes("/api/data-sources")) {
        return json({ dataSources: [mysqlSource] });
      }
      return json({});
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const Page = Route.options.component as ComponentType | undefined;
  if (!Page) {
    throw new Error("The data sources route has no page.");
  }
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client }, createElement(Page)));
  });
  return { root, host };
}

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function buttonByText(text: string): HTMLButtonElement {
  const button = [...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === text);
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error(`No button ${text}`);
  }
  return button;
}

function summaryValue(label: string): string {
  const term = [...document.querySelectorAll("dt")].find((node) => node.textContent === label);
  return term?.nextElementSibling?.textContent ?? "";
}

async function chooseKind(label: string): Promise<void> {
  const dialog = document.querySelector('[role="dialog"]');
  const combo = dialog?.querySelector('[role="combobox"]');
  if (!(combo instanceof HTMLButtonElement)) {
    throw new Error("The kind list is missing.");
  }
  await act(async () => {
    combo.click();
  });
  const option = [...document.querySelectorAll('[role="option"]')].find((node) =>
    node.textContent?.trim().startsWith(label),
  );
  if (!(option instanceof HTMLElement)) {
    throw new Error(`No kind ${label}`);
  }
  await act(async () => {
    option.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    option.click();
  });
}

function labeledCheckbox(text: string): HTMLInputElement {
  const label = [...document.querySelectorAll("label")].find((node) => node.textContent?.includes(text));
  const input = label?.querySelector('input[type="checkbox"]');
  if (!(input instanceof HTMLInputElement)) {
    throw new Error(`No checkbox ${text}`);
  }
  return input;
}

function pemField(): HTMLTextAreaElement {
  const field = document.querySelector('textarea[placeholder="Paste a PEM certificate"]');
  if (!(field instanceof HTMLTextAreaElement)) {
    throw new Error("The CA PEM field is missing.");
  }
  return field;
}

describe("Data sources page", () => {
  it("shows the CA flag and the self-signed flag for a saved MySQL source", async () => {
    const mounted = await mountPage();
    await expect.poll(() => document.body.textContent ?? "").toContain("Analytics warehouse");
    expect(summaryValue("CA certificate")).toBe("Yes");
    expect(summaryValue("Accept self-signed")).toBe("No");
    await act(async () => {
      mounted.root.unmount();
    });
    mounted.host.remove();
  });

  it("shows the CA PEM field and the self-signed option on the MySQL form", async () => {
    const mounted = await mountPage();
    await expect.poll(() => document.body.textContent ?? "").toContain("Add data source");
    await act(async () => {
      buttonByText("Add data source").click();
    });
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("CA certificate PEM");

    await chooseKind("MySQL");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("CA certificate PEM");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Accept a self-signed server certificate",
    );
    expect(document.body.textContent).toContain(
      "Turn on Use SSL to set a CA certificate or to accept a self-signed certificate.",
    );
    expect(pemField().disabled).toBe(true);
    expect(labeledCheckbox("Accept a self-signed server certificate").disabled).toBe(true);

    await act(async () => {
      labeledCheckbox("Use SSL").click();
    });
    const pem = pemField();
    expect(pem.disabled).toBe(false);
    const certificate = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----";
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(pem, certificate);
      pem.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(pemField().value).toBe(certificate);
    expect(labeledCheckbox("Accept a self-signed server certificate").checked).toBe(false);
    await act(async () => {
      labeledCheckbox("Accept a self-signed server certificate").click();
    });
    expect(labeledCheckbox("Accept a self-signed server certificate").checked).toBe(true);
    expect(document.body.textContent).not.toContain("Turn on Use SSL");

    await act(async () => {
      mounted.root.unmount();
    });
    mounted.host.remove();
  });
});
