import { mintGatewayCredential } from "@dash/cloud";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Route as Mcp } from "../routes/mcp.ts";
import { platformCollection } from "./db.ts";
import { ensurePersonalWorkspace } from "./services/workspaces.ts";
import { addMember, findAccountByEmail } from "./tenancy/accounts.ts";
import { runInOrganization } from "./tenancy/context.ts";
import { createOrganization } from "./tenancy/provisioning.ts";
import { setOrganizationSuspended } from "./tenancy/registry.ts";
import { withRequestTenant } from "./tenancy/request.ts";
import { destroyAppDatabase } from "./test-db.ts";
import { TEST_ORGANIZATION, createUser, useFreshOrganization } from "./test-organization.ts";

type Handler = (input: { request: Request; params: Record<string, string> }) => Promise<Response> | Response;
type RouteHandlers = { options: { server?: { handlers?: unknown } } };

const SECRET = "gateway-test-secret-value-32bytes";
const INSTANCE = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function call(route: RouteHandlers, request: Request): Promise<Response> {
  const handlers = route.options.server!.handlers as Record<string, Handler>;
  return withRequestTenant(request, async () => handlers.POST!({ request, params: {} }));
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

/** Add one admin to the organization, and return the personal workspace. */
function adaWorkspace(): Promise<string> {
  return runInOrganization(TEST_ORGANIZATION, async () => {
    const user = await createUser({ email: "ada@example.com", name: "Ada", password: "password123", role: "admin" });
    return ensurePersonalWorkspace(user.id);
  });
}

describe("gateway credential on the instance MCP endpoint", () => {
  beforeEach(async () => {
    await useFreshOrganization();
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
    // The control plane writes this record. The gateway then works with no variable for the id.
    delete process.env.DASH_CLOUD_INSTANCE_ID;
    const workspaceId = await adaWorkspace();
    await (await platformCollection<{ _id: string; instanceId: string }>("cloud_instance")).insertOne({
      _id: "instance",
      instanceId: INSTANCE,
    });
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
    const workspaceId = await adaWorkspace();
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

  it("refuses a credential when the server has two organizations, because it names none", async () => {
    const workspaceId = await adaWorkspace();
    const credential = await mintGatewayCredential({
      secret: SECRET,
      instanceId: INSTANCE,
      organizationId: "org_a",
      workspaceId,
      accountId: "acct_a",
      email: "ada@example.com",
      scopes: ["dashboard:read"],
    });
    expect((await call(Mcp, mcpInitialize(credential))).status).toBe(200);
    // Ada is also a member of the second one, where her personal workspace has the same id.
    const second = await createOrganization("Second");
    const ada = (await findAccountByEmail("ada@example.com"))!;
    await addMember(second, ada, "admin");
    await runInOrganization(second, () => ensurePersonalWorkspace(ada._id));
    expect((await call(Mcp, mcpInitialize(credential))).status).toBe(401);
    // The credential does not move to the second one while the first one is suspended.
    await setOrganizationSuspended(TEST_ORGANIZATION.id, true);
    expect((await call(Mcp, mcpInitialize(credential))).status).toBe(401);
  });
});
