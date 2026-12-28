import { describe, expect, it } from "vitest";
import { instanceForOrganization } from "./access.ts";
import {
  backupInstance,
  MemoryBackupCatalog,
  MemoryInstanceDatabase,
  restoreInstance,
} from "./backup.ts";
import { CloudOpError } from "./errors.ts";
import {
  cancelDeleteInstance,
  finalizeDeleteInstance,
  requestDeleteInstance,
  resumeInstance,
  rollbackInstance,
  stopInstance,
  upgradeInstance,
} from "./lifecycle.ts";
import { MemoryComputeProvider } from "./memory-provider.ts";
import { CLOUD_MCP_ERROR_CODES, CLOUD_MCP_TOOLS } from "./mcp-tools.ts";
import { provisionInstance } from "./provision.ts";
import { MemoryInstanceRegistry } from "./registry.ts";
import { r2BackupConfigured, MemoryBackupStore } from "./storage.ts";
import { r2BackupStoreFromEnv } from "./r2-store.ts";
import { isInstanceDatabaseName } from "./ids.ts";

const baseDomain = "example.test";

function provisionInput(overrides: Record<string, string | number | undefined> = {}) {
  return {
    switchValue: "true",
    organizationId: "org_a",
    displayName: "Acme",
    slug: "acme",
    baseDomain,
    ...overrides,
  };
}

async function setup() {
  const registry = new MemoryInstanceRegistry();
  const provider = new MemoryComputeProvider();
  const created = await provisionInstance(provisionInput(), { registry, runs: registry, provider });
  const deps = {
    registry,
    provider,
    switchValue: "true" as string | undefined,
    now: () => new Date("2026-12-28T00:00:00.000Z"),
    graceMs: 60_000,
  };
  return { registry, provider, created, deps };
}

describe("lifecycle state transitions", () => {
  it("stops an active instance and resumes it", async () => {
    const { created, deps, provider } = await setup();
    const stopped = await stopInstance(deps, "org_a", created.instance.instanceId);
    expect(stopped.observedStatus).toBe("stopped");
    expect(provider.instances.get(created.instance.instanceId)?.running).toBe(false);
    const resumed = await resumeInstance(deps, "org_a", created.instance.instanceId);
    expect(resumed.observedStatus).toBe("active");
    expect(provider.instances.get(created.instance.instanceId)?.running).toBe(true);
  });

  it("refuses an invalid transition", async () => {
    const { created, deps } = await setup();
    await expect(resumeInstance(deps, "org_a", created.instance.instanceId)).rejects.toMatchObject({
      code: "invalid_state",
    });
  });

  it("soft-deletes only after the typed hostname and keeps the hostname reserved", async () => {
    const { created, deps, registry } = await setup();
    await expect(
      requestDeleteInstance(deps, "org_a", created.instance.instanceId, "wrong"),
    ).rejects.toMatchObject({ code: "confirm_mismatch" });
    const deleting = await requestDeleteInstance(
      deps,
      "org_a",
      created.instance.instanceId,
      created.instance.hostname,
    );
    expect(deleting.observedStatus).toBe("deleting");
    expect(deleting.deleteAfter).toBe("2026-12-28T00:01:00.000Z");
    await expect(
      provisionInstance(provisionInput({ organizationId: "org_b", displayName: "Other" }), {
        registry,
        runs: registry,
        provider: new MemoryComputeProvider(),
      }),
    ).rejects.toMatchObject({ name: "HostnameTakenError" });
    await expect(
      provisionInstance(provisionInput(), {
        registry,
        runs: registry,
        provider: new MemoryComputeProvider(),
      }),
    ).rejects.toMatchObject({ name: "HostnameTakenError" });
    await expect(
      finalizeDeleteInstance(deps, "org_a", created.instance.instanceId),
    ).rejects.toMatchObject({ code: "grace_period" });
  });

  it("cancels a delete during the grace period", async () => {
    const { created, deps } = await setup();
    await requestDeleteInstance(deps, "org_a", created.instance.instanceId, created.instance.hostname);
    const cancelled = await cancelDeleteInstance(deps, "org_a", created.instance.instanceId);
    expect(cancelled.observedStatus).toBe("stopped");
    expect(cancelled.deleteAfter).toBeNull();
  });

  it("refuses a cancel after the grace period", async () => {
    const { created, deps } = await setup();
    await requestDeleteInstance(deps, "org_a", created.instance.instanceId, created.instance.hostname);
    const later = {
      ...deps,
      now: () => new Date("2026-12-28T00:02:00.000Z"),
    };
    await expect(
      cancelDeleteInstance(later, "org_a", created.instance.instanceId),
    ).rejects.toMatchObject({ code: "invalid_state" });
  });

  it("finalizes a delete after the grace period and never reuses the hostname", async () => {
    const { created, deps, registry } = await setup();
    await requestDeleteInstance(deps, "org_a", created.instance.instanceId, created.instance.hostname);
    const later = {
      ...deps,
      now: () => new Date("2026-12-28T00:02:00.000Z"),
    };
    const deleted = await finalizeDeleteInstance(later, "org_a", created.instance.instanceId);
    expect(deleted.observedStatus).toBe("deleted");
    expect(deleted.hostnameReleasedAt).toBeTruthy();
    expect(await registry.countLive("org_a")).toBe(0);
    const again = await finalizeDeleteInstance(later, "org_a", created.instance.instanceId);
    expect(again.observedStatus).toBe("deleted");
    expect(await registry.countLive("org_a")).toBe(0);
    await expect(
      provisionInstance(provisionInput({ slug: "acme", displayName: "Again" }), {
        registry,
        runs: registry,
        provider: new MemoryComputeProvider(),
      }),
    ).rejects.toMatchObject({ name: "HostnameTakenError" });
  });
});

describe("cross-tenant isolation", () => {
  it("hides each lifecycle and backup operation from another organization", async () => {
    const { created, deps, registry, provider } = await setup();
    const other = await provisionInstance(
      provisionInput({ organizationId: "org_b", displayName: "Other", slug: "other" }),
      { registry, runs: registry, provider },
    );
    expect(await instanceForOrganization(registry, "org_b", created.instance.instanceId)).toBeUndefined();
    await expect(stopInstance(deps, "org_b", created.instance.instanceId)).rejects.toBeInstanceOf(
      CloudOpError,
    );
    await expect(stopInstance(deps, "org_b", created.instance.instanceId)).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(
      requestDeleteInstance(deps, "org_b", created.instance.instanceId, created.instance.hostname),
    ).rejects.toMatchObject({ code: "not_found" });
    const database = new MemoryInstanceDatabase();
    await database.replaceCollections(created.instance.databaseName, [
      { name: "users", documents: [{ _id: "u1", name: "Ada" }] },
    ]);
    const backupDeps = {
      registry,
      store: new MemoryBackupStore(),
      catalog: new MemoryBackupCatalog(),
      database,
      switchValue: "true",
    };
    const exported = await backupInstance(backupDeps, "org_a", created.instance.instanceId);
    await expect(
      backupInstance(backupDeps, "org_b", created.instance.instanceId),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      restoreInstance(backupDeps, "org_b", {
        backupId: exported.backup.backupId,
        targetInstanceId: other.instance.instanceId,
      }),
    ).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("organization instance limit", () => {
  it("refuses a create when the organization is at the limit", async () => {
    const registry = new MemoryInstanceRegistry();
    const provider = new MemoryComputeProvider();
    await provisionInstance(provisionInput({ maxInstances: 1 }), {
      registry,
      runs: registry,
      provider,
    });
    await expect(
      provisionInstance(provisionInput({ slug: "acme-dev", displayName: "Dev", maxInstances: 1 }), {
        registry,
        runs: registry,
        provider,
      }),
    ).rejects.toMatchObject({ code: "instance_limit" });
  });
});

describe("upgrade and rollback", () => {
  it("records the previous version and restores it", async () => {
    const { created, deps, provider } = await setup();
    const upgraded = await upgradeInstance(deps, "org_a", created.instance.instanceId, {
      appVersion: "1.2.0",
      image: "dash-web-2",
      size: "standard-1",
    });
    expect(upgraded.appVersion).toBe("1.2.0");
    expect(upgraded.previousAppVersion).toBe("0.0.0");
    expect(provider.instances.get(created.instance.instanceId)?.spec).toEqual({
      size: "standard-1",
      image: "dash-web-2",
    });
    const rolled = await rollbackInstance(deps, "org_a", created.instance.instanceId);
    expect(rolled.appVersion).toBe("0.0.0");
    expect(rolled.size).toBe("basic");
  });

  it("restores the previous spec when a rollback health check fails", async () => {
    const { created, deps, provider, registry } = await setup();
    await upgradeInstance(deps, "org_a", created.instance.instanceId, {
      appVersion: "1.2.0",
      image: "dash-web-2",
      size: "standard-1",
    });
    provider.failHealth = true;
    await expect(rollbackInstance(deps, "org_a", created.instance.instanceId)).rejects.toMatchObject({
      code: "unhealthy",
    });
    const stored = await registry.get(created.instance.instanceId);
    expect(stored?.appVersion).toBe("1.2.0");
    expect(provider.instances.get(created.instance.instanceId)?.spec).toEqual({
      size: "standard-1",
      image: "dash-web-2",
    });
  });
});

describe("backup and restore integrity", () => {
  it("round-trips documents and rejects a tampered payload", async () => {
    const { created, registry } = await setup();
    const database = new MemoryInstanceDatabase();
    await database.replaceCollections(created.instance.databaseName, [
      { name: "users", documents: [{ _id: "u1", email: "ada@example.com" }] },
      { name: "dashboards", documents: [{ _id: "d1", name: "Main" }] },
    ]);
    const store = new MemoryBackupStore();
    const catalog = new MemoryBackupCatalog();
    const deps = {
      registry,
      store,
      catalog,
      database,
      switchValue: "true",
    };
    const exported = await backupInstance(deps, "org_a", created.instance.instanceId);
    await database.replaceCollections(created.instance.databaseName, [
      { name: "users", documents: [{ _id: "u2" }] },
    ]);
    const restored = await restoreInstance(deps, "org_a", {
      backupId: exported.backup.backupId,
      targetInstanceId: created.instance.instanceId,
    });
    expect(restored.manifest.payloadSha256).toBe(exported.backup.payloadSha256);
    expect(await database.readCollection(created.instance.databaseName, "users")).toEqual([
      { _id: "u1", email: "ada@example.com" },
    ]);

    const key = exported.backup.storageKey;
    const raw = await store.get(key);
    const parsed = JSON.parse(new TextDecoder().decode(raw)) as {
      payload: { collections: Array<{ documents: unknown[] }> };
    };
    parsed.payload.collections[0]!.documents = [{ _id: "tampered" }];
    await store.put(key, new TextEncoder().encode(JSON.stringify(parsed)));
    await expect(
      restoreInstance(deps, "org_a", {
        backupId: exported.backup.backupId,
        targetInstanceId: created.instance.instanceId,
      }),
    ).rejects.toMatchObject({ code: "integrity_failed" });
  });

  it("restores into a new instance of the same organization", async () => {
    const { created, registry, provider } = await setup();
    const second = await provisionInstance(
      provisionInput({ slug: "acme-dev", displayName: "Dev" }),
      { registry, runs: registry, provider },
    );
    const database = new MemoryInstanceDatabase();
    await database.replaceCollections(created.instance.databaseName, [
      { name: "users", documents: [{ _id: "u1" }] },
    ]);
    const deps = {
      registry,
      store: new MemoryBackupStore(),
      catalog: new MemoryBackupCatalog(),
      database,
      switchValue: "true",
    };
    const exported = await backupInstance(deps, "org_a", created.instance.instanceId);
    await restoreInstance(deps, "org_a", {
      backupId: exported.backup.backupId,
      targetInstanceId: second.instance.instanceId,
    });
    expect(await database.readCollection(second.instance.databaseName, "users")).toEqual([{ _id: "u1" }]);
  });
});

describe("R2 adapter switch", () => {
  it("stays off unless each R2 value is set", () => {
    expect(r2BackupConfigured({})).toBe(false);
    expect(r2BackupStoreFromEnv({})).toBeUndefined();
    expect(
      r2BackupConfigured({
        accountId: "acct",
        accessKeyId: "key",
        secretAccessKey: "secret",
        bucket: "bucket",
      }),
    ).toBe(true);
  });

  it("refuses an R2 account or bucket value that is not a host label", () => {
    expect(() =>
      r2BackupStoreFromEnv({
        DASH_CLOUD_R2_ACCOUNT_ID: "acct.example",
        DASH_CLOUD_R2_ACCESS_KEY_ID: "key",
        DASH_CLOUD_R2_SECRET_ACCESS_KEY: "secret",
        DASH_CLOUD_R2_BUCKET: "bucket",
      }),
    ).toThrow(/not configured/);
  });
});

describe("instance database names", () => {
  it("accepts only a dash_ name with a 32-character instance id", () => {
    expect(isInstanceDatabaseName("dash_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).toBe(true);
    expect(isInstanceDatabaseName("dash_cloud_abcd")).toBe(false);
    expect(isInstanceDatabaseName("admin")).toBe(false);
  });
});

describe("cloud MCP tool schemas", () => {
  it("gives each tool an input schema and lists the stable error codes", () => {
    expect(CLOUD_MCP_TOOLS.length).toBeGreaterThan(0);
    for (const tool of CLOUD_MCP_TOOLS) {
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(tool.name).toMatch(/_cloud_/);
    }
    expect(CLOUD_MCP_ERROR_CODES).toContain("not_found");
    expect(CLOUD_MCP_ERROR_CODES).toContain("confirm_mismatch");
    expect(CLOUD_MCP_TOOLS.map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        "list_cloud_instances",
        "create_cloud_instance",
        "delete_cloud_instance",
        "backup_cloud_instance",
        "restore_cloud_instance",
        "upgrade_cloud_instance",
      ]),
    );
  });
});
