import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route as DataSourceItem } from "../routes/api/data-sources.$id.ts";
import { Route as DataSourceSchema } from "../routes/api/data-sources.$id.schema.ts";
import { closeAdapters } from "./adapters/registry.ts";
import { createSession } from "./auth.ts";
import { createDataSource } from "./services/data-sources.ts";
import { destroyAppDatabase } from "./test-db.ts";
import { createUser, inTestOrganization, useFreshOrganization } from "./test-organization.ts";

inTestOrganization();

type Handler = (input: { request: Request; params: Record<string, string> }) => Promise<Response>;
type RouteHandlers = { options: { server?: { handlers?: unknown } } };

function call(route: RouteHandlers, session: string, id: string) {
  const request = new Request("http://localhost/api", {
    method: "GET",
    headers: { cookie: `dash_session=${session}` },
  });
  const handlers = route.options.server!.handlers as Record<string, Handler>;
  return handlers.GET!({ request, params: { id } });
}

describe("schema route failures", () => {
  beforeEach(async () => {
    await useFreshOrganization();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await closeAdapters();
    await destroyAppDatabase();
  });

  it("returns a sanitized 502 when a readable source cannot connect", async () => {
    const admin = await createUser({
      email: "schema-dead@example.com",
      name: "Ada",
      password: "password123",
      role: "admin",
    });
    const session = await createSession(admin.id);
    const source = await createDataSource({
      name: "Dead warehouse",
      description: "",
      config: {
        kind: "postgres",
        host: "127.0.0.1",
        port: 1,
        database: "dash",
        user: "reader",
        password: "super-secret-password",
      },
      createdBy: admin.id,
    });
    const logs: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });

    expect((await call(DataSourceItem, session, source.id)).status).toBe(200);
    const response = await call(DataSourceSchema, session, source.id);
    const body = await response.json();
    const text = JSON.stringify(body);
    const logText = logs.join("\n");

    expect(response.status).toBe(502);
    expect(body).toEqual({
      ok: false,
      code: "schema_failed",
      message: "Dash could not read the source schema.",
    });
    expect(text).not.toContain("127.0.0.1");
    expect(text).not.toContain("super-secret-password");
    expect(text).not.toContain("reader");
    expect(logText).toContain(source.id);
    expect(logText).not.toContain("127.0.0.1");
    expect(logText).not.toContain("super-secret-password");
    expect(logText).not.toContain("reader");
  });

  it("returns a sanitized 502 when a readable Oracle source has no password", async () => {
    const admin = await createUser({
      email: "schema-oracle@example.com",
      name: "Ada",
      password: "password123",
      role: "admin",
    });
    const session = await createSession(admin.id);
    const source = await createDataSource({
      name: "Oracle warehouse",
      description: "",
      config: {
        kind: "oracle",
        host: "db.example.oraclecloud.com",
        port: 1522,
        database: "demo_high",
        user: "oracle_reader",
      },
      createdBy: admin.id,
    });
    const logs: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });

    expect((await call(DataSourceItem, session, source.id)).status).toBe(200);
    const response = await call(DataSourceSchema, session, source.id);
    const body = await response.json();
    const text = JSON.stringify(body);
    const logText = logs.join("\n");

    expect(response.status).toBe(502);
    expect(body).toEqual({
      ok: false,
      code: "schema_failed",
      message: "Dash could not read the source schema.",
    });
    expect(text).not.toContain("db.example.oraclecloud.com");
    expect(text).not.toContain("oracle_reader");
    expect(logText).toContain(source.id);
    expect(logText).not.toContain("db.example.oraclecloud.com");
    expect(logText).not.toContain("oracle_reader");
  });
});
