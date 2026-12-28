import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createUser } from "../auth.ts";
import { datasets, getDb, refreshAudit, refreshExecutionControl } from "../db.ts";
import { ensurePersonalWorkspace } from "../services/workspaces.ts";
import { destroyAppDatabase, useFreshAppDatabase } from "../test-db.ts";
import type { WorkspaceAuthContext } from "../http.ts";
import { getRefreshAudit } from "./actions.ts";
import {
  DEMO_REFRESH_AUDIT_ACTION,
  DEMO_REFRESH_AUDIT_WORKSPACE,
  demoEnvironmentAllowsRefresh,
  enableDemoRefreshExecution,
  startDemoRefreshBoot,
} from "./demo-execution.ts";
import { envAllowsRefreshExecution, holdRefreshChecksUntil, refreshExecutionAllowed } from "./switch.ts";

const previous = {
  demo: process.env.DEMO_ENVIRONMENT,
  execution: process.env.DASH_REFRESH_EXECUTION,
};

const DEMO_VALUES: Array<string | undefined> = [undefined, "", "false", "true", " TRUE ", "TRUE", "1", "yes"];
const EXECUTION_VALUES: Array<string | undefined> = [undefined, "", "1", "true", "false", "TRUE", "yes", " true "];

function restoreEnv(): void {
  if (previous.demo === undefined) delete process.env.DEMO_ENVIRONMENT;
  else process.env.DEMO_ENVIRONMENT = previous.demo;
  if (previous.execution === undefined) delete process.env.DASH_REFRESH_EXECUTION;
  else process.env.DASH_REFRESH_EXECUTION = previous.execution;
}

function setGate(name: "DEMO_ENVIRONMENT" | "DASH_REFRESH_EXECUTION", value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

async function settingsDoc() {
  return (await refreshExecutionControl()).findOne({ _id: "refresh_execution" });
}

async function auditRows() {
  return (await refreshAudit())
    .find({ action: DEMO_REFRESH_AUDIT_ACTION, actorUserId: "system" })
    .toArray();
}

async function leftoverControl() {
  return (await getDb()).collection<{ _id: string; enabled: boolean }>("refresh_control").findOne({ _id: "global" });
}

describe("demo refresh execution boot", () => {
  beforeEach(async () => {
    await useFreshAppDatabase();
    delete process.env.DEMO_ENVIRONMENT;
    delete process.env.DASH_REFRESH_EXECUTION;
    holdRefreshChecksUntil(Promise.resolve());
  });
  afterEach(async () => {
    holdRefreshChecksUntil(Promise.resolve());
    restoreEnv();
    await destroyAppDatabase();
  });

  it("registers the boot plugin on the web server", () => {
    const vite = readFileSync(new URL("../../../vite.config.ts", import.meta.url), "utf8");
    const plugin = readFileSync(new URL("../plugins/demo-refresh-execution.ts", import.meta.url), "utf8");
    expect(vite).toContain("./src/server/plugins/demo-refresh-execution.ts");
    expect(plugin).toContain("startDemoRefreshBoot");
  });

  it.each(DEMO_VALUES.flatMap((demo) => EXECUTION_VALUES.map((execution) => ({ demo, execution }))))(
    "writes the settings document only when demo is $demo and execution is $execution",
    async ({ demo, execution }) => {
      setGate("DEMO_ENVIRONMENT", demo);
      setGate("DASH_REFRESH_EXECUTION", execution);
      const allowed = demoEnvironmentAllowsRefresh(demo) && envAllowsRefreshExecution(execution);
      expect(await enableDemoRefreshExecution()).toBe(allowed);
      if (allowed) {
        expect(await settingsDoc()).toMatchObject({ _id: "refresh_execution", enabled: true });
        expect(await auditRows()).toHaveLength(1);
        expect(await refreshExecutionAllowed()).toBe(true);
      } else {
        expect(await settingsDoc()).toBeNull();
        expect(await auditRows()).toEqual([]);
        expect(await refreshExecutionAllowed()).toBe(false);
      }
    },
  );

  it("never writes the settings document when DEMO_ENVIRONMENT is false", async () => {
    process.env.DEMO_ENVIRONMENT = "false";
    process.env.DASH_REFRESH_EXECUTION = "true";
    await (await refreshExecutionControl()).insertOne({ _id: "refresh_execution", enabled: false });
    expect(await enableDemoRefreshExecution()).toBe(false);
    expect(await settingsDoc()).toMatchObject({ enabled: false });
    expect(await auditRows()).toEqual([]);
  });

  it("leaves an enabled settings document unchanged when DEMO_ENVIRONMENT is false", async () => {
    process.env.DEMO_ENVIRONMENT = "false";
    process.env.DASH_REFRESH_EXECUTION = "true";
    await (await refreshExecutionControl()).insertOne({ _id: "refresh_execution", enabled: true });
    expect(await enableDemoRefreshExecution()).toBe(false);
    expect(await settingsDoc()).toMatchObject({ enabled: true });
    expect(await auditRows()).toEqual([]);
    expect(await refreshExecutionAllowed()).toBe(true);
  });

  it("keeps one settings document and one audit row after a second boot", async () => {
    process.env.DEMO_ENVIRONMENT = "true";
    process.env.DASH_REFRESH_EXECUTION = "true";
    expect(await enableDemoRefreshExecution()).toBe(true);
    expect(await enableDemoRefreshExecution()).toBe(true);
    expect(await (await refreshExecutionControl()).countDocuments({ _id: "refresh_execution" })).toBe(1);
    expect(await auditRows()).toHaveLength(1);
    const rows = await auditRows();
    expect(rows[0]).toMatchObject({
      workspaceId: DEMO_REFRESH_AUDIT_WORKSPACE,
      actorUserId: "system",
      action: DEMO_REFRESH_AUDIT_ACTION,
      targetKind: "settings",
      targetId: "refresh_execution",
      result: "ok",
    });
  });

  it("turns an existing disabled document on and does not touch refresh_control", async () => {
    process.env.DEMO_ENVIRONMENT = "true";
    process.env.DASH_REFRESH_EXECUTION = "true";
    await (await refreshExecutionControl()).insertOne({ _id: "refresh_execution", enabled: false });
    await (await getDb()).collection<{ _id: string; enabled: boolean }>("refresh_control").insertOne({
      _id: "global",
      enabled: false,
    });
    expect(await enableDemoRefreshExecution()).toBe(true);
    expect(await settingsDoc()).toMatchObject({ enabled: true });
    expect(await leftoverControl()).toMatchObject({ _id: "global", enabled: false });
  });

  it("makes the first refresh check wait for the boot write", async () => {
    process.env.DEMO_ENVIRONMENT = "true";
    process.env.DASH_REFRESH_EXECUTION = "true";
    let release: (() => void) | undefined;
    const delayed = new Promise<void>((resolve) => {
      release = resolve;
    });
    holdRefreshChecksUntil(
      delayed.then(async () => {
        await enableDemoRefreshExecution();
      }),
    );
    const pending = refreshExecutionAllowed();
    expect(await settingsDoc()).toBeNull();
    release?.();
    expect(await pending).toBe(true);
    expect(await settingsDoc()).toMatchObject({ enabled: true });
  });

  it("shows the system boot audit row in a workspace audit read", async () => {
    process.env.DEMO_ENVIRONMENT = "true";
    process.env.DASH_REFRESH_EXECUTION = "true";
    expect(await enableDemoRefreshExecution()).toBe(true);
    const admin = await createUser({
      email: "boot-audit@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const auth: WorkspaceAuthContext = {
      user: admin,
      scopes: ["read", "write", "mcp"],
      via: "session",
      workspace: {
        id: workspaceId,
        name: "Personal",
        kind: "personal",
        ownerId: admin.id,
        role: "owner",
        canManage: true,
        createdAt: admin.createdAt,
      },
    };
    await (await refreshAudit()).insertOne({
      _id: "other-system-row",
      workspaceId: DEMO_REFRESH_AUDIT_WORKSPACE,
      actorUserId: "system",
      credentialId: null,
      action: "other_system_action",
      targetKind: "settings",
      targetId: "other",
      result: "ok",
      code: null,
      createdAt: admin.createdAt,
    });
    const listed = await getRefreshAudit(auth, {});
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.audit.some((row) => row.action === DEMO_REFRESH_AUDIT_ACTION)).toBe(true);
      expect(listed.audit.some((row) => row.action === "other_system_action")).toBe(false);
    }
    const other = await createUser({
      email: "boot-audit-other@example.com",
      name: "Other",
      password: "password123",
      role: "member",
    });
    const otherWorkspace = await ensurePersonalWorkspace(other.id);
    const otherListed = await getRefreshAudit(
      {
        ...auth,
        user: other,
        workspace: {
          id: otherWorkspace,
          name: "Personal",
          kind: "personal",
          ownerId: other.id,
          role: "owner",
          canManage: true,
          createdAt: other.createdAt,
        },
      },
      {},
    );
    expect(otherListed.ok).toBe(true);
    if (otherListed.ok) {
      expect(otherListed.audit.some((row) => row.action === DEMO_REFRESH_AUDIT_ACTION)).toBe(true);
      expect(otherListed.audit.some((row) => row.action === "other_system_action")).toBe(false);
    }
    expect(await auditRows()).toHaveLength(1);
    expect((await auditRows())[0]).toMatchObject({
      workspaceId: DEMO_REFRESH_AUDIT_WORKSPACE,
      actorUserId: "system",
      action: DEMO_REFRESH_AUDIT_ACTION,
    });
  });

  it("writes the boot audit row on the first refresh check after deploy", async () => {
    process.env.DEMO_ENVIRONMENT = "true";
    process.env.DASH_REFRESH_EXECUTION = "true";
    expect(await settingsDoc()).toBeNull();
    expect(await auditRows()).toEqual([]);
    expect(await refreshExecutionAllowed()).toBe(true);
    expect(await settingsDoc()).toMatchObject({ enabled: true });
    expect(await auditRows()).toHaveLength(1);
  });

  it("keeps one boot row when concurrent containers write", async () => {
    process.env.DEMO_ENVIRONMENT = "true";
    process.env.DASH_REFRESH_EXECUTION = "true";
    const results = await Promise.all(Array.from({ length: 8 }, () => enableDemoRefreshExecution()));
    expect(results.every(Boolean)).toBe(true);
    expect(await (await refreshExecutionControl()).countDocuments({ _id: "refresh_execution" })).toBe(1);
    expect(await auditRows()).toHaveLength(1);
    const checks = await Promise.all(Array.from({ length: 8 }, () => refreshExecutionAllowed()));
    expect(checks.every(Boolean)).toBe(true);
    expect(await auditRows()).toHaveLength(1);
  });

  it("returns no tenant data on the system boot audit row", async () => {
    process.env.DEMO_ENVIRONMENT = "true";
    process.env.DASH_REFRESH_EXECUTION = "true";
    expect(await enableDemoRefreshExecution()).toBe(true);
    const admin = await createUser({
      email: "boot-audit-safe@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const auth: WorkspaceAuthContext = {
      user: admin,
      scopes: ["read", "write", "mcp"],
      via: "session",
      workspace: {
        id: workspaceId,
        name: "Personal",
        kind: "personal",
        ownerId: admin.id,
        role: "owner",
        canManage: true,
        createdAt: admin.createdAt,
      },
    };
    await (await refreshAudit()).updateOne(
      { _id: DEMO_REFRESH_AUDIT_ACTION },
      { $set: { detail: "mongodb://dash:s3cret@db.example:27017/tenant", credentialId: "tenant-token" } },
    );
    await (await refreshAudit()).insertOne({
      _id: "forged-boot-row",
      workspaceId: DEMO_REFRESH_AUDIT_WORKSPACE,
      actorUserId: "system",
      credentialId: "tenant-token",
      action: DEMO_REFRESH_AUDIT_ACTION,
      targetKind: "settings",
      targetId: "refresh_execution",
      result: "ok",
      code: null,
      detail: "host=db.example password=s3cret",
      createdAt: admin.createdAt,
    });
    await (await datasets()).insertOne({
      _id: "boot-audit-dataset",
      workspaceId,
      name: "Boot audit",
      description: "",
      origin: "merged",
      schema: [{ name: "account_id", type: "string", nullable: false }],
      rowCount: 0,
      truncated: false,
      prompt: null,
      spec: null,
      sources: [],
      createdBy: admin.id,
      createdAt: admin.createdAt,
    });
    const listed = await getRefreshAudit(auth, {});
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      const boot = listed.audit.find((row) => row.id === DEMO_REFRESH_AUDIT_ACTION);
      expect(boot).toEqual({
        id: DEMO_REFRESH_AUDIT_ACTION,
        actorUserId: "system",
        credentialId: null,
        action: DEMO_REFRESH_AUDIT_ACTION,
        targetKind: "settings",
        targetId: "refresh_execution",
        result: "ok",
        code: null,
        detail: null,
        createdAt: boot?.createdAt,
      });
      expect(JSON.stringify(boot)).not.toContain("s3cret");
      expect(JSON.stringify(boot)).not.toContain("db.example");
      expect(JSON.stringify(boot)).not.toContain(workspaceId);
      expect(JSON.stringify(boot)).not.toContain(admin.email);
      expect(listed.audit.some((row) => row.id === "forged-boot-row")).toBe(false);
    }
    const scoped = await getRefreshAudit(auth, { datasetId: "boot-audit-dataset" });
    expect(scoped.ok).toBe(true);
    if (scoped.ok) {
      expect(scoped.audit.some((row) => row.action === DEMO_REFRESH_AUDIT_ACTION)).toBe(false);
    }
  });

  it("starts the boot write from the plugin entry", async () => {
    process.env.DEMO_ENVIRONMENT = "true";
    process.env.DASH_REFRESH_EXECUTION = "1";
    startDemoRefreshBoot();
    expect(await refreshExecutionAllowed()).toBe(true);
    expect(await settingsDoc()).toMatchObject({ enabled: true });
    expect(await auditRows()).toHaveLength(1);
  });
});
