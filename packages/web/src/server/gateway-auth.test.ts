import { mintGatewayCredential } from "@dash/cloud";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Route as Mcp } from "../routes/mcp.ts";
import { createUser } from "./auth.ts";
import { getDb } from "./db.ts";
import { ensurePersonalWorkspace } from "./services/workspaces.ts";
import { destroyAppDatabase, useFreshAppDatabase } from "./test-db.ts";

type Handler = (input: { request: Request; params: Record<string, string> }) => Promise<Response> | Response;
type RouteHandlers = { options: { server?: { handlers?: unknown } } };

const SECRET = "gateway-test-secret-value-32bytes";
const INSTANCE = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function call(route: RouteHandlers, request: Request): Promise<Response> {
  const handlers = route.options.server!.handlers as Record<string, Handler>;
  return Promise.resolve(handlers.POST!({ request, params: {} }));
}

function mcpInitialize(token?: string): Request {
  return new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } },
    }),
  });
}

describe("gateway credential on the instance MCP endpoint", () => {
  beforeEach(async () => {
    await useFreshAppDatabase();
    process.env.DASH_CLOUD_GATEWAY = "true";
    process.env.DASH_CLOUD_GATEWAY_SECRET = SECRET;
    process.env.DASH_CLOUD_INSTANCE_ID = INSTANCE;
  });

  afterEach(async () => {
    delete process.env.DASH_CLOUD_GATEWAY;
    delete process.env.DASH_CLOUD_GATEWAY_SECRET;
    delete process.env.DASH_CLOUD_INSTANCE_ID;
    await destroyAppDatabase();
  });

  it("accepts a short-lived gateway credential and refuses a Cloud access token", async () => {
    const user = await createUser({
      email: "ada@example.com",
      name: "Ada",
      password: "password123",
      role: "admin",
    });
    const workspaceId = await ensurePersonalWorkspace(user.id);
    await (await getDb()).collection<{ _id: string; instanceId: string }>("settings").updateOne(
      { _id: "cloud_instance" },
      { $set: { instanceId: INSTANCE } },
      { upsert: true },
    );
    const credential = await mintGatewayCredential({
      secret: SECRET,
      instanceId: INSTANCE,
      organizationId: "org_a",
      workspaceId,
      accountId: "acct_a",
      email: "ada@example.com",
      scopes: ["dashboard:read"],
    });
    const accepted = await call(Mcp, mcpInitialize(credential));
    expect(accepted.status).toBe(200);
    const listed = await call(
      Mcp,
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${credential}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      }),
    );
    const text = (await listed.text()).trim();
    const json = text.startsWith("{") ? text : text.slice(text.indexOf("{"));
    const payload = JSON.parse(json) as { result?: { tools?: Array<{ name: string }> } };
    expect(payload.result?.tools?.map((tool) => tool.name) ?? []).not.toContain("create_dashboard");

    const cloudToken = await call(Mcp, mcpInitialize("dash_cloud_at_not-a-real-token"));
    expect(cloudToken.status).toBe(401);
  });

  it("refuses a credential for a different instance and an expired credential", async () => {
    const user = await createUser({
      email: "ada@example.com",
      name: "Ada",
      password: "password123",
      role: "admin",
    });
    const workspaceId = await ensurePersonalWorkspace(user.id);
    const other = await mintGatewayCredential({
      secret: SECRET,
      instanceId: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      organizationId: "org_a",
      workspaceId,
      accountId: "acct_a",
      email: "ada@example.com",
      scopes: ["dashboard:read"],
    });
    expect((await call(Mcp, mcpInitialize(other))).status).toBe(401);

    const expired = await mintGatewayCredential({
      secret: SECRET,
      instanceId: INSTANCE,
      organizationId: "org_a",
      workspaceId,
      accountId: "acct_a",
      email: "ada@example.com",
      scopes: ["dashboard:read"],
      now: 1_000,
      ttlMs: 1,
    });
    expect((await call(Mcp, mcpInitialize(expired))).status).toBe(401);
  });
});
