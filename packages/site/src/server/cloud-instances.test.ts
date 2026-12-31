import { MemoryComputeProvider, releaseInstanceHostname } from "@dash/cloud";
import { MongoClient } from "mongodb";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createAccount, findAccount } from "./accounts";
import {
  instanceForSession,
  listInstancesForSession,
  provisionForOrganization,
  resolveActiveHostname,
} from "./cloud-instances";
import { MongoInstanceRegistry } from "./cloud-registry";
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
  await dropTestDatabase();
});

describe("cloud instance registry", () => {
  test("stores the instance under the session organization and hides it from another organization", async () => {
    const first = await createAccount(ada);
    const second = await createAccount({
      ...ada,
      email: "grace@example.com",
      organization: "Compilers",
    });
    const owner = await findAccount(first.accountId);
    const other = await findAccount(second.accountId);
    if (!owner || !other) throw new Error("The account is missing.");

    const created = await provisionForOrganization(
      {
        organizationId: owner.organization._id,
        displayName: "Acme",
        slug: "acme",
      },
      new MemoryComputeProvider(),
    );
    createdDatabases.push(created.instance.databaseName);
    expect(created.instance.organizationId).toBe(owner.organization._id);
    expect(created.instance.hostname).toBe("acme.example.test");
    expect(created.ownerInviteToken).toBeTruthy();
    expect(await resolveActiveHostname("acme.example.test")).toBe(created.instance.instanceId);
    expect(await resolveActiveHostname("acme.customer.test")).toBeUndefined();
    expect(
      await instanceForSession(other.organization._id, created.instance.instanceId),
    ).toBeUndefined();
    expect(await listInstancesForSession(other.organization._id)).toEqual([]);
    expect(await listInstancesForSession(owner.organization._id)).toHaveLength(1);

    const uri = process.env.DASH_CLOUD_MONGODB_URI;
    if (!uri) throw new Error("The test database is missing.");
    const client = new MongoClient(uri);
    try {
      await client.connect();
      const invite = await client
        .db(created.instance.databaseName)
        .collection<{ _id: string; tokenHash?: string }>("cloud_instance")
        .findOne({ _id: "owner_invite" });
      expect(invite?.tokenHash).toBe(created.instance.ownerInviteHash);
      expect(JSON.stringify(invite)).not.toContain(created.ownerInviteToken);
    } finally {
      await client.close();
    }
  });

  test("does not reuse a hostname after release", async () => {
    const first = await createAccount(ada);
    const owner = await findAccount(first.accountId);
    if (!owner) throw new Error("The account is missing.");
    const created = await provisionForOrganization(
      {
        organizationId: owner.organization._id,
        displayName: "Acme",
        slug: "acme",
      },
      new MemoryComputeProvider(),
    );
    createdDatabases.push(created.instance.databaseName);
    await releaseInstanceHostname(
      new MongoInstanceRegistry(),
      owner.organization._id,
      created.instance.instanceId,
    );
    expect(await resolveActiveHostname("acme.example.test")).toBeUndefined();
    await expect(
      provisionForOrganization(
        {
          organizationId: owner.organization._id,
          displayName: "Acme Two",
          slug: "acme",
        },
        new MemoryComputeProvider(),
      ),
    ).rejects.toMatchObject({ name: "HostnameTakenError" });
  });

  test("does not provision or resolve when the switch is off", async () => {
    delete process.env.DASH_CLOUD_INSTANCES;
    const created = await createAccount(ada);
    const owner = await findAccount(created.accountId);
    if (!owner) throw new Error("The account is missing.");
    await expect(
      provisionForOrganization({
        organizationId: owner.organization._id,
        displayName: "Acme",
        slug: "acme",
      }),
    ).rejects.toMatchObject({ name: "CloudInstancesDisabledError" });
    expect(await resolveActiveHostname("acme.example.test")).toBeUndefined();
  });
});
