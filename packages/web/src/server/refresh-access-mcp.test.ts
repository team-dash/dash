import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MergeSpec, PublicUser } from "@dash/core";
import { createUser, issueApiToken, revokeApiToken } from "./auth.ts";
import { apiTokens, datasets, refreshJobs } from "./db.ts";
import { mcpHandler } from "./mcp.ts";
import { destroyAppDatabase, useFreshAppDatabase } from "./test-db.ts";
import { createDataSource, updateDataSource } from "./services/data-sources.ts";
import { importMergedDataset, setDatasetVisibility } from "./services/datasets.ts";
import { createWorkspace, ensurePersonalWorkspace, setWorkspaceMember } from "./services/workspaces.ts";

type ToolBody = { ok?: boolean; code?: string; message?: string; mode?: string };

function mcpRequest(body: string): Request {
  return new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body,
  });
}

function jsonFromBody(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) return trimmed;
  const dataLine = trimmed
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith("data:"));
  if (!dataLine) throw new Error(`No JSON body in MCP response: ${text.slice(0, 200)}`);
  return dataLine.slice(dataLine.indexOf("{"));
}

async function callTool(
  userId: string,
  workspaceId: string,
  name: string,
  args: unknown,
  options: { scopes?: string[]; tokenId?: string } = {},
): Promise<ToolBody> {
  const response = await mcpHandler.fetch(
    mcpRequest(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })),
    {
      authInfo: {
        token: "test-token",
        clientId: userId,
        scopes: options.scopes ?? ["read", "write", "mcp"],
        extra: { workspaceId, tokenId: options.tokenId, via: options.tokenId ? "token" : "session" },
      },
    },
  );
  expect(response.status).toBe(200);
  const result = JSON.parse(jsonFromBody(await response.text())).result as {
    isError?: boolean;
    content?: Array<{ text?: string }>;
    structuredContent?: ToolBody;
  };
  if (result.structuredContent) return result.structuredContent;
  const text = result.content?.[0]?.text ?? "";
  return JSON.parse(text) as ToolBody;
}

function mergeSpec(leftId: string, rightId: string): MergeSpec {
  return {
    sourceA: { dataSourceId: leftId, resource: "customers" },
    sourceB: { dataSourceId: rightId, resource: "orders" },
    joinType: "inner",
    keys: [{ left: "id", right: "id" }],
    columns: [{ output: "id", source: "a", column: "id" }],
    filters: [],
    dedupe: "all",
    keyCoercion: "strict",
    outputSchema: [{ name: "id", type: "text", nullable: false }],
  };
}

function payload(leftId: string, rightId: string) {
  const spec = mergeSpec(leftId, rightId);
  return { name: "Customers", spec, schema: spec.outputSchema, rows: [{ id: "a1" }] };
}

describe("MCP refresh authorization", () => {
  let admin: PublicUser;
  let workspaceId: string;
  let leftId: string;
  let rightId: string;

  beforeEach(async () => {
    await useFreshAppDatabase();
    admin = await createUser({
      email: "ada@example.com",
      name: "Ada",
      password: "password123",
      role: "admin",
    });
    workspaceId = await ensurePersonalWorkspace(admin.id);
    leftId = (
      await createDataSource({
        name: "Left",
        description: "",
        config: { kind: "postgres", host: "127.0.0.1", database: "left", user: "analyst" },
        createdBy: admin.id,
      })
    ).id;
    rightId = (
      await createDataSource({
        name: "Right",
        description: "",
        config: { kind: "postgres", host: "127.0.0.1", database: "right", user: "analyst" },
        createdBy: admin.id,
      })
    ).id;
  });

  afterEach(async () => {
    await destroyAppDatabase();
  });

  async function approvedDataset() {
    return importMergedDataset({
      workspaceId,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      payload: payload(leftId, rightId),
      access: { workspaceId, includeUnowned: false },
      approval: { userId: admin.id },
    });
  }

  it("blocks a viewer on MCP refresh tools", async () => {
    const shared = await createWorkspace(admin, "Finance");
    const viewer = await createUser({ email: "vi@example.com", name: "Vi", password: "password123", role: "member" });
    await setWorkspaceMember(admin, shared.id, viewer.id, "viewer");
    const listed = await mcpHandler.fetch(
      mcpRequest(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })),
      {
        authInfo: {
          token: "test-token",
          clientId: viewer.id,
          scopes: ["read", "write", "mcp"],
          extra: { workspaceId: shared.id, via: "session" },
        },
      },
    );
    const tools = JSON.parse(jsonFromBody(await listed.text())).result.tools as Array<{ name: string }>;
    expect(tools.map((tool) => tool.name)).not.toContain("refresh_dataset");
    expect(tools.map((tool) => tool.name)).not.toContain("cancel_refresh");
    expect(tools.map((tool) => tool.name)).not.toContain("get_refresh_status");
  });

  it("blocks a cross-workspace recipient on MCP", async () => {
    const finance = await createWorkspace(admin, "Finance");
    const bea = await createUser({ email: "bea@example.com", name: "Bea", password: "password123", role: "member" });
    const left = await createDataSource({
      name: "Left",
      description: "",
      config: { kind: "postgres", host: "127.0.0.1", database: "left", user: "analyst" },
      createdBy: admin.id,
      workspaceId: finance.id,
    });
    const right = await createDataSource({
      name: "Right",
      description: "",
      config: { kind: "postgres", host: "127.0.0.1", database: "right", user: "analyst" },
      createdBy: admin.id,
      workspaceId: finance.id,
    });
    const dataset = await importMergedDataset({
      workspaceId: finance.id,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      payload: payload(left.id, right.id),
      access: { workspaceId: finance.id, includeUnowned: false },
      approval: { userId: admin.id },
    });
    await setDatasetVisibility(
      { userId: admin.id, workspaceId: finance.id, canEdit: true, canManage: true },
      dataset.id,
      { kind: "organization", userIds: [] },
    );
    const body = await callTool(bea.id, await ensurePersonalWorkspace(bea.id), "refresh_dataset", { datasetId: dataset.id });
    expect(body).toEqual({ ok: false, code: "not_found", message: "Dataset not found" });
  });

  it("blocks a revoked MCP token id", async () => {
    const dataset = await approvedDataset();
    const issued = await issueApiToken({
      userId: admin.id,
      workspaceId,
      name: "agent",
      scopes: ["read", "write", "mcp"],
      expiresAt: null,
    });
    await revokeApiToken(admin.id, issued.record.id);
    const body = await callTool(admin.id, workspaceId, "refresh_dataset", { datasetId: dataset.id }, { tokenId: issued.record.id });
    expect(body.code).toBe("unauthenticated");
  });

  it("keeps an imported MCP spec static until approval", async () => {
    const dataset = await importMergedDataset({
      workspaceId,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      payload: payload(leftId, rightId),
      access: { workspaceId, includeUnowned: false },
    });
    const blocked = await callTool(admin.id, workspaceId, "refresh_dataset", { datasetId: dataset.id });
    expect(blocked.code).toBe("refresh_approval_required");
    const approved = await callTool(admin.id, workspaceId, "approve_refresh_recipe", {
      datasetId: dataset.id,
      confirmed: true,
    });
    expect(approved.ok).toBe(true);
    const after = await callTool(admin.id, workspaceId, "refresh_dataset", { datasetId: dataset.id });
    expect(after.code).toBe("refresh_disabled");
  });

  it("returns the same MCP error for a missing job id and an inaccessible job id", async () => {
    const dataset = await approvedDataset();
    await (await refreshJobs()).insertOne({
      _id: "job-owned",
      datasetId: dataset.id,
      workspaceId,
      createdBy: admin.id,
      status: "queued",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const other = await createUser({ email: "cy@example.com", name: "Cy", password: "password123", role: "member" });
    const missing = await callTool(admin.id, workspaceId, "get_refresh_status", { jobId: "guessed-job" });
    const hidden = await callTool(other.id, await ensurePersonalWorkspace(other.id), "get_refresh_status", { jobId: "job-owned" });
    expect(missing).toEqual({ ok: false, code: "not_found", message: "Refresh job not found" });
    expect(hidden).toEqual(missing);
    const cancelMissing = await callTool(admin.id, workspaceId, "cancel_refresh", { jobId: "guessed-job" });
    const cancelHidden = await callTool(other.id, await ensurePersonalWorkspace(other.id), "cancel_refresh", { jobId: "job-owned" });
    expect(cancelMissing).toEqual(cancelHidden);
  });

  it("pauses MCP refresh after a source or audience change", async () => {
    const dataset = await approvedDataset();
    await updateDataSource({ workspaceId, includeUnowned: false }, leftId, { description: "changed" });
    const sourcePause = await callTool(admin.id, workspaceId, "refresh_dataset", { datasetId: dataset.id });
    expect(sourcePause.code).toBe("refresh_reapproval_required");

    const again = await approvedDataset();
    await setDatasetVisibility(
      { userId: admin.id, workspaceId, canEdit: true, canManage: true },
      again.id,
      { kind: "organization", userIds: [] },
    );
    const audiencePause = await callTool(admin.id, workspaceId, "refresh_dataset", { datasetId: again.id });
    expect(audiencePause.code).toBe("refresh_reapproval_required");
  });

  it("does not persist the MCP access token", async () => {
    const dataset = await approvedDataset();
    const issued = await issueApiToken({
      userId: admin.id,
      workspaceId,
      name: "agent",
      scopes: ["read", "write", "mcp"],
      expiresAt: null,
    });
    await callTool(admin.id, workspaceId, "refresh_dataset", { datasetId: dataset.id }, { tokenId: issued.record.id });
    const stored = JSON.stringify({
      datasets: await (await datasets()).find({}).toArray(),
      jobs: await (await refreshJobs()).find({}).toArray(),
      tokens: await (await apiTokens()).find({}).toArray(),
    });
    expect(stored.includes(issued.token)).toBe(false);
  });

  it("authorizes an approved MCP recipe and still returns refresh_disabled", async () => {
    const dataset = await approvedDataset();
    const body = await callTool(admin.id, workspaceId, "refresh_dataset", { datasetId: dataset.id });
    expect(body).toEqual({ ok: false, code: "refresh_disabled", message: "Refresh is off." });
  });

  it("rejects MCP refresh when the write scope is absent", async () => {
    const dataset = await approvedDataset();
    const listed = await mcpHandler.fetch(
      mcpRequest(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })),
      {
        authInfo: {
          token: "test-token",
          clientId: admin.id,
          scopes: ["read", "mcp"],
          extra: { workspaceId, via: "session" },
        },
      },
    );
    const tools = JSON.parse(jsonFromBody(await listed.text())).result.tools as Array<{ name: string }>;
    expect(tools.map((tool) => tool.name)).not.toContain("refresh_dataset");
    void dataset;
  });
});
