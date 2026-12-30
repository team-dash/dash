import { MemoryComputeProvider } from "@dash/cloud";
import { MongoClient } from "mongodb";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { GET as getInstanceRoute } from "~/app/api/cloud/instances/[instanceId]/route";
import { POST as stopInstanceRoute } from "~/app/api/cloud/instances/[instanceId]/stop/route";
import {
  POST as createInstanceRoute,
  GET as listInstancesRoute,
} from "~/app/api/cloud/instances/route";
import { createAccount, findAccount } from "./accounts";
import { MongoInstanceDatabase } from "./cloud-database";
import {
  backupInstanceOp,
  createInstanceOp,
  deleteInstanceOp,
  getInstanceOp,
  listAuditOp,
  listInstancesOp,
  provisionForOrganization,
  restoreInstanceOp,
  resumeInstanceOp,
  stopInstanceOp,
  upgradeInstanceOp,
} from "./cloud-instances";
import { handleCloudMcp } from "./cloud-mcp";
import { findCloudApiTokenAccount, issueCloudApiToken } from "./cloud-tokens";
import { accounts, getDb } from "./db";
import { createSession, SESSION_COOKIE } from "./sessions";
import { dropTestDatabase, useTestDatabase } from "./test-db";

const ada = {
  name: "Ada Lovelace",
  email: "ada@example.com",
  organization: "Analytical Engines",
  password: "correct horse battery",
};

const createdDatabases: string[] = [];

beforeEach(() => {
  useTestDatabase();
  process.env.DASH_CLOUD_INSTANCES = "true";
  process.env.DASH_CLOUD_BASE_DOMAIN = "example.test";
  process.env.DASH_CLOUD_MAX_INSTANCES_PER_ORG = "2";
  process.env.DASH_CLOUD_DELETE_GRACE_MS = "60000";
});

afterEach(async () => {
  const uri = process.env.DASH_CLOUD_MONGODB_URI;
  if (uri && createdDatabases.length > 0) {
    const client = new MongoClient(uri);
    try {
      await client.connect();
      for (const name of createdDatabases) {
        await client.db(name).dropDatabase();
      }
    } finally {
      await client.close();
    }
  }
  createdDatabases.length = 0;
  delete process.env.DASH_CLOUD_INSTANCES;
  delete process.env.DASH_CLOUD_BASE_DOMAIN;
  delete process.env.DASH_CLOUD_MAX_INSTANCES_PER_ORG;
  delete process.env.DASH_CLOUD_DELETE_GRACE_MS;
  await dropTestDatabase();
});

async function owner(email = ada.email, organization = ada.organization) {
  const created = await createAccount({ ...ada, email, organization });
  const account = await findAccount(created.accountId);
  if (!account) throw new Error("The account is missing.");
  return account;
}

describe("cloud phase 2 operations", () => {
  test("lists two instances for one organization and hides them from another organization", async () => {
    const first = await owner();
    const second = await owner("grace@example.com", "Compilers");
    const provider = new MemoryComputeProvider();
    const prod = await provisionForOrganization(
      { organizationId: first.organization._id, displayName: "Prod", slug: "hyphen" },
      provider,
    );
    const dev = await provisionForOrganization(
      { organizationId: first.organization._id, displayName: "Dev", slug: "hyphen-dev" },
      provider,
    );
    createdDatabases.push(prod.instance.databaseName, dev.instance.databaseName);
    const listed = await listInstancesOp(first.organization._id, first.account._id);
    expect(listed.ok).toBe(true);
    if (listed.ok) expect(listed.instances).toHaveLength(2);
    const hidden = await getInstanceOp(
      second.organization._id,
      second.account._id,
      prod.instance.instanceId,
    );
    expect(hidden).toMatchObject({ ok: false, code: "not_found" });
    const stopOther = await stopInstanceOp(
      second.organization._id,
      second.account._id,
      prod.instance.instanceId,
      provider,
    );
    expect(stopOther).toMatchObject({ ok: false, code: "not_found" });
    const ownerAudit = await listAuditOp(first.organization._id, first.account._id);
    const otherAudit = await listAuditOp(second.organization._id, second.account._id);
    expect(ownerAudit.ok && otherAudit.ok).toBe(true);
    if (ownerAudit.ok && otherAudit.ok) {
      expect(otherAudit.audit.every((row) => row.organizationId === second.organization._id)).toBe(
        true,
      );
      expect(ownerAudit.audit.every((row) => row.organizationId === first.organization._id)).toBe(
        true,
      );
      const ownerIds = new Set(ownerAudit.audit.map((row) => row.auditId));
      expect(otherAudit.audit.some((row) => ownerIds.has(row.auditId))).toBe(false);
    }
  });

  test("enforces the per-organization limit", async () => {
    const first = await owner();
    const provider = new MemoryComputeProvider();
    const one = await createInstanceOp(
      first.organization._id,
      first.account._id,
      { displayName: "Prod", slug: "prod" },
      provider,
    );
    const two = await createInstanceOp(
      first.organization._id,
      first.account._id,
      { displayName: "Dev", slug: "devbox" },
      provider,
    );
    expect(one.ok && two.ok).toBe(true);
    const listed = await listInstancesOp(first.organization._id, first.account._id);
    expect(listed.ok).toBe(true);
    const third = await createInstanceOp(
      first.organization._id,
      first.account._id,
      { displayName: "Stage", slug: "stage" },
      provider,
    );
    expect(third).toMatchObject({ ok: false, code: "instance_limit" });
  });

  test("stops, resumes, and soft-deletes with a typed hostname", async () => {
    const first = await owner();
    const provider = new MemoryComputeProvider();
    const created = await provisionForOrganization(
      { organizationId: first.organization._id, displayName: "Prod", slug: "prod" },
      provider,
    );
    createdDatabases.push(created.instance.databaseName);
    const stopped = await stopInstanceOp(
      first.organization._id,
      first.account._id,
      created.instance.instanceId,
      provider,
    );
    expect(stopped.ok).toBe(true);
    if (stopped.ok) expect(stopped.instance.observedStatus).toBe("stopped");
    const resumed = await resumeInstanceOp(
      first.organization._id,
      first.account._id,
      created.instance.instanceId,
      provider,
    );
    expect(resumed.ok).toBe(true);
    const denied = await deleteInstanceOp(
      first.organization._id,
      first.account._id,
      created.instance.instanceId,
      "nope",
      provider,
    );
    expect(denied).toMatchObject({ ok: false, code: "confirm_mismatch" });
    const deleting = await deleteInstanceOp(
      first.organization._id,
      first.account._id,
      created.instance.instanceId,
      created.instance.hostname,
      provider,
    );
    expect(deleting.ok).toBe(true);
    if (deleting.ok) expect(deleting.instance.observedStatus).toBe("deleting");
  });

  test("backs up and restores with an integrity check", async () => {
    const first = await owner();
    const provider = new MemoryComputeProvider();
    const created = await provisionForOrganization(
      { organizationId: first.organization._id, displayName: "Prod", slug: "prod" },
      provider,
    );
    createdDatabases.push(created.instance.databaseName);
    const uri = process.env.DASH_CLOUD_MONGODB_URI;
    if (!uri) throw new Error("The test database is missing.");
    const client = new MongoClient(uri);
    try {
      await client.connect();
      await client
        .db(created.instance.databaseName)
        .collection<{ _id: string; email: string }>("users")
        .insertOne({ _id: "u1", email: "ada@example.com" });
    } finally {
      await client.close();
    }
    const backup = await backupInstanceOp(
      first.organization._id,
      first.account._id,
      created.instance.instanceId,
    );
    expect(backup.ok).toBe(true);
    if (!backup.ok) return;
    const writer = new MongoClient(uri);
    try {
      await writer.connect();
      await writer.db(created.instance.databaseName).collection("users").deleteMany({});
      await writer
        .db(created.instance.databaseName)
        .collection<{ _id: string }>("users")
        .insertOne({ _id: "u2" });
    } finally {
      await writer.close();
    }
    const restored = await restoreInstanceOp(
      first.organization._id,
      first.account._id,
      backup.backup.backupId,
      created.instance.instanceId,
    );
    expect(restored.ok).toBe(true);
    const reader = new MongoClient(uri);
    try {
      await reader.connect();
      const users = await reader
        .db(created.instance.databaseName)
        .collection("users")
        .find({})
        .toArray();
      expect(users).toEqual([expect.objectContaining({ _id: "u1", email: "ada@example.com" })]);
    } finally {
      await reader.close();
    }
  });

  test("records an upgrade", async () => {
    const first = await owner();
    const provider = new MemoryComputeProvider();
    const created = await provisionForOrganization(
      { organizationId: first.organization._id, displayName: "Prod", slug: "prod" },
      provider,
    );
    createdDatabases.push(created.instance.databaseName);
    const upgraded = await upgradeInstanceOp(
      first.organization._id,
      first.account._id,
      created.instance.instanceId,
      { appVersion: "1.1.0", size: "standard-1" },
      provider,
    );
    expect(upgraded.ok).toBe(true);
    if (upgraded.ok) expect(upgraded.instance.appVersion).toBe("1.1.0");
  });
});

describe("cloud MCP", () => {
  test("lists tools with input schemas and returns stable errors", async () => {
    const first = await owner();
    const listed = (await handleCloudMcp(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      first.organization._id,
      first.account._id,
    )) as { result: { tools: Array<{ name: string; inputSchema: { type: string } }> } };
    expect(listed.result.tools.length).toBeGreaterThan(0);
    for (const tool of listed.result.tools) {
      expect(tool.inputSchema.type).toBe("object");
    }
    const denied = (await handleCloudMcp(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "get_cloud_instance", arguments: { instanceId: "missing" } },
      },
      first.organization._id,
      first.account._id,
    )) as { result: { structuredContent: { ok: boolean; code: string; message: string } } };
    expect(denied.result.structuredContent).toMatchObject({
      ok: false,
      code: "not_found",
    });
    expect(denied.result.structuredContent.message).toBeTruthy();
  });

  test("accepts an owner token for the same organization", async () => {
    const first = await owner();
    const issued = await issueCloudApiToken(first.account._id, first.organization._id);
    const found = await findCloudApiTokenAccount(issued.token);
    expect(found?.organization._id).toBe(first.organization._id);
    expect(await findCloudApiTokenAccount("wrong")).toBeNull();
  });

  test("hides another organization instance on the MCP get tool", async () => {
    const first = await owner();
    const second = await owner("grace@example.com", "Compilers");
    const provider = new MemoryComputeProvider();
    const created = await provisionForOrganization(
      { organizationId: first.organization._id, displayName: "Prod", slug: "prod" },
      provider,
    );
    createdDatabases.push(created.instance.databaseName);
    const denied = (await handleCloudMcp(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "get_cloud_instance",
          arguments: { instanceId: created.instance.instanceId },
        },
      },
      second.organization._id,
      second.account._id,
    )) as { result: { structuredContent: { ok: boolean; code: string } } };
    expect(denied.result.structuredContent).toMatchObject({ ok: false, code: "not_found" });
  });

  test("refuses self-serve instance create with a stable contact error", async () => {
    const first = await owner();
    const denied = (await handleCloudMcp(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "create_cloud_instance",
          arguments: { displayName: "Prod", slug: "prod" },
        },
      },
      first.organization._id,
      first.account._id,
    )) as { result: { structuredContent: { ok: boolean; code: string; message: string } } };
    expect(denied.result.structuredContent).toEqual({
      ok: false,
      code: "contact_required",
      message: "Contact us to get an instance.",
    });
  });
});

describe("cloud HTTP authorization", () => {
  test("requires an owner session and hides another organization instance", async () => {
    const first = await owner();
    const second = await owner("grace@example.com", "Compilers");
    const provider = new MemoryComputeProvider();
    const created = await provisionForOrganization(
      { organizationId: first.organization._id, displayName: "Prod", slug: "prod" },
      provider,
    );
    createdDatabases.push(created.instance.databaseName);
    const firstSession = await createSession(first.account._id);
    const secondSession = await createSession(second.account._id);

    const anonymous = await listInstancesRoute(
      new Request("http://site.test/api/cloud/instances/"),
    );
    expect(anonymous.status).toBe(401);

    const listed = await listInstancesRoute(
      new Request("http://site.test/api/cloud/instances/", {
        headers: { cookie: `${SESSION_COOKIE}=${firstSession.token}` },
      }),
    );
    expect(listed.status).toBe(200);
    const listedBody = (await listed.json()) as { instances: Array<{ instanceId: string }> };
    expect(listedBody.instances.map((row) => row.instanceId)).toEqual([
      created.instance.instanceId,
    ]);

    const hidden = await getInstanceRoute(
      new Request(`http://site.test/api/cloud/instances/${created.instance.instanceId}/`, {
        headers: { cookie: `${SESSION_COOKIE}=${secondSession.token}` },
      }),
      { params: Promise.resolve({ instanceId: created.instance.instanceId }) },
    );
    expect(hidden.status).toBe(404);
    expect(await hidden.json()).toMatchObject({ ok: false, code: "not_found" });

    const stopHidden = await stopInstanceRoute(
      new Request(`http://site.test/api/cloud/instances/${created.instance.instanceId}/stop/`, {
        method: "POST",
        headers: { cookie: `${SESSION_COOKIE}=${secondSession.token}` },
      }),
      { params: Promise.resolve({ instanceId: created.instance.instanceId }) },
    );
    expect(stopHidden.status).toBe(404);

    const createDenied = await createInstanceRoute(
      new Request("http://site.test/api/cloud/instances/", {
        method: "POST",
        headers: {
          cookie: `${SESSION_COOKIE}=${firstSession.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ displayName: "New", slug: "newbox" }),
      }),
    );
    expect(createDenied.status).toBe(403);
    expect(await createDenied.json()).toEqual({
      ok: false,
      code: "contact_required",
      message: "Contact us to get an instance.",
    });

    delete process.env.DASH_CLOUD_INSTANCES;
    const switchedOff = await listInstancesRoute(
      new Request("http://site.test/api/cloud/instances/", {
        headers: { cookie: `${SESSION_COOKIE}=${firstSession.token}` },
      }),
    );
    expect(switchedOff.status).toBe(404);
  });

  test("refuses a Cloud token after the account leaves the token organization", async () => {
    const first = await owner();
    const second = await owner("grace@example.com", "Compilers");
    const issued = await issueCloudApiToken(first.account._id, first.organization._id);
    await accounts(await getDb()).updateOne(
      { _id: first.account._id },
      { $set: { organizationId: second.organization._id } },
    );
    expect(await findCloudApiTokenAccount(issued.token)).toBeNull();
  });

  test("refuses to drop a database that is not an instance database", async () => {
    await expect(new MongoInstanceDatabase().dropDatabase("admin")).rejects.toThrow(/not valid/);
  });
});
