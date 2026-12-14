import { afterEach, describe, expect, it, vi } from "vitest";
import { createDatasetExporter } from "./exporter.ts";

const PASSWORD = "example-password";
const TOKEN = "session-token";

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

function installFetch(): void {
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof URL ? new URL(input.href) : new URL(typeof input === "string" ? input : input.url);
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? init.body : null;
    seen.push({ url, authorization: headers.get("authorization"), body });
    if (url.pathname === "/session/v1/login-request") {
      return jsonResponse({ success: true, data: { token: TOKEN } });
    }
    return jsonResponse({ success: true, data: { rowtype: [{ name: "present" }], rowset: [] } });
  });
}

describe("Snowflake export HTTP", () => {
  it("sends the SQL to the Snowflake SQL API", async () => {
    installFetch();
    const exporter = createDatasetExporter({
      kind: "snowflake",
      account: "xy12345",
      user: "analyst",
      password: PASSWORD,
      warehouse: "COMPUTE_WH",
      database: "ANALYTICS",
      schema: "PUBLIC",
      role: "DASH_ROLE",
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

    const login = seen.find((request) => request.url.pathname === "/session/v1/login-request");
    expect(login?.url.hostname).toBe("xy12345.snowflakecomputing.com");
    expect(login?.url.protocol).toBe("https:");
    expect(login?.url.searchParams.get("warehouse")).toBe("COMPUTE_WH");
    expect(login?.url.searchParams.get("databaseName")).toBe("ANALYTICS");
    expect(login?.url.searchParams.get("schemaName")).toBe("PUBLIC");
    expect(login?.url.searchParams.get("roleName")).toBe("DASH_ROLE");
    const loginBody = JSON.parse(login?.body ?? "{}") as { data?: { PASSWORD?: string; LOGIN_NAME?: string } };
    expect(loginBody.data?.LOGIN_NAME).toBe("analyst");
    expect(loginBody.data?.PASSWORD).toBe(PASSWORD);

    const queries = seen.filter((request) => request.url.pathname === "/queries/v1/query-request");
    expect(queries.length).toBeGreaterThan(0);
    const statements = queries.map((request) => {
      const payload = JSON.parse(request.body ?? "{}") as { sqlText?: string };
      return payload.sqlText ?? "";
    });
    expect(queries.every((request) => request.authorization === `Snowflake Token="${TOKEN}"`)).toBe(true);
    expect(statements.some((sql) => sql.includes('CREATE TABLE "exports"."orders"'))).toBe(true);
    expect(statements.some((sql) => sql.includes("INSERT INTO") && sql.includes("NULL") && sql.includes("'Ada'"))).toBe(
      true,
    );
    expect(statements.join("\n")).not.toContain(PASSWORD);
    expect(seen.some((request) => request.url.pathname === "/session" && request.url.searchParams.get("delete") === "true")).toBe(
      true,
    );
  });
});
