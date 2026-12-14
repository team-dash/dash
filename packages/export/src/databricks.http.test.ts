import { afterEach, describe, expect, it, vi } from "vitest";
import { createDatasetExporter } from "./exporter.ts";

const TOKEN = "dapi-example-token";

interface SeenRequest {
  url: URL;
  authorization: string | null;
  body: string | null;
}

const seen: SeenRequest[] = [];

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  seen.length = 0;
  vi.unstubAllGlobals();
});

describe("Databricks export HTTP", () => {
  it("sends the SQL to the Statement Execution API", async () => {
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof URL ? new URL(input.href) : new URL(typeof input === "string" ? input : input.url);
      const headers = new Headers(init?.headers);
      const body = typeof init?.body === "string" ? init.body : null;
      seen.push({ url, authorization: headers.get("authorization"), body });
      return jsonResponse({
        statement_id: "stmt-1",
        status: { state: "SUCCEEDED" },
        manifest: { schema: { columns: [] } },
        result: { data_array: [] },
      });
    });

    const exporter = createDatasetExporter({
      kind: "databricks",
      host: "adb-1.12.azuredatabricks.net",
      httpPath: "/sql/1.0/warehouses/abc",
      token: TOKEN,
      catalog: "main",
      schema: "analytics",
    });
    await exporter.exportDataset({
      dataset: {
        name: "Orders",
        columns: [
          { name: "label", type: "string", nullable: false },
          { name: "note", type: "string", nullable: true },
        ],
        rows: [{ label: "Ada", note: null }],
      },
      target: { namespace: "exports", name: "orders" },
      mode: "create",
      confirmReplace: false,
    });
    await exporter.close();

    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((request) => request.url.protocol === "https:")).toBe(true);
    expect(seen.every((request) => request.url.hostname === "adb-1.12.azuredatabricks.net")).toBe(true);
    expect(seen.every((request) => request.url.pathname === "/api/2.0/sql/statements")).toBe(true);
    expect(seen.every((request) => request.authorization === `Bearer ${TOKEN}`)).toBe(true);
    const statements = seen.map((request) => {
      const payload = JSON.parse(request.body ?? "{}") as {
        warehouse_id?: string;
        catalog?: string;
        schema?: string;
        statement?: string;
      };
      expect(payload.warehouse_id).toBe("abc");
      expect(payload.catalog).toBe("main");
      expect(payload.schema).toBe("analytics");
      return payload.statement ?? "";
    });
    expect(statements.some((sql) => sql.includes("CREATE SCHEMA IF NOT EXISTS `main`.`exports`"))).toBe(true);
    expect(statements.some((sql) => sql.includes("CREATE TABLE `main`.`exports`.`orders`"))).toBe(true);
    expect(statements.some((sql) => sql.includes("INSERT INTO") && sql.includes("NULL") && sql.includes("'Ada'"))).toBe(
      true,
    );
    expect(statements.join("\n")).not.toContain(TOKEN);
  });
});
