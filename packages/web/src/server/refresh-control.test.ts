import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb, refreshControls } from "./db.ts";
import {
  REFRESH_DISABLED,
  REFRESH_PAUSED,
  canAcceptWebhook,
  canAdmit,
  canClaim,
  canPublish,
  canSchedule,
  emergencyStop,
  isCancelActive,
  pauseNewWork,
  readRefreshControl,
  updateRefreshControl,
  type RefreshActor,
  type RefreshDecision,
  type RefreshSwitches,
} from "./refresh-control.ts";
import { destroyAppDatabase, useFreshAppDatabase } from "./test-db.ts";

const ALL_ON: RefreshSwitches = {
  webhookIntake: true,
  scheduling: true,
  admission: true,
  claims: true,
  publication: true,
  cancelActive: false,
};

const ALLOW_KEYS = ["webhookIntake", "scheduling", "admission", "claims", "publication"] as const;

function operator(userId = "op-1") {
  return { kind: "deployment-operator" as const, userId };
}

function code(decision: RefreshDecision): string | undefined {
  return decision.ok ? undefined : decision.code;
}

async function allowCodes(datasetId?: string) {
  return {
    webhookIntake: code(await canAcceptWebhook(datasetId)),
    scheduling: code(await canSchedule(datasetId)),
    admission: code(await canAdmit(datasetId)),
    claims: code(await canClaim(datasetId)),
    publication: code(await canPublish(datasetId)),
    cancel: await isCancelActive(),
  };
}

describe("refresh control routes", () => {
  it("keeps the controls off workspace routes and MCP", () => {
    const root = new URL("../", import.meta.url);
    const files = [new URL("./mcp.ts", import.meta.url).pathname];
    collect(new URL("./routes/", root).pathname, files);
    const needles = ["refresh-control", "updateRefreshControl", "DASH_REFRESH_DISABLED", "DASH_REFRESH_OPERATOR_IDS"];
    const hits: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const needle of needles) {
        if (text.includes(needle)) hits.push(`${file} ${needle}`);
      }
    }
    expect(hits).toEqual([]);
  });
});

function collect(dir: string, files: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      collect(path, files);
      continue;
    }
    if (path.endsWith(".ts") || path.endsWith(".tsx")) files.push(path);
  }
}

describe("refresh controls", () => {
  beforeEach(async () => {
    delete process.env.DASH_REFRESH_DISABLED;
    delete process.env.DASH_REFRESH_OPERATOR_IDS;
    await useFreshAppDatabase();
  });

  afterEach(async () => {
    delete process.env.DASH_REFRESH_DISABLED;
    delete process.env.DASH_REFRESH_OPERATOR_IDS;
    await destroyAppDatabase();
  });

  it("denies every action when the flag and the document are absent", async () => {
    expect(await allowCodes()).toEqual({
      webhookIntake: REFRESH_DISABLED,
      scheduling: REFRESH_DISABLED,
      admission: REFRESH_DISABLED,
      claims: REFRESH_DISABLED,
      publication: REFRESH_DISABLED,
      cancel: true,
    });
  });

  it("blocks new work when the document is missing or corrupt", async () => {
    process.env.DASH_REFRESH_DISABLED = "0";
    expect(code(await canAdmit())).toBe(REFRESH_DISABLED);
    expect(await isCancelActive()).toBe(true);

    await (await refreshControls()).insertOne({
      _id: "global",
      switches: "no",
    } as never);
    expect(code(await canClaim())).toBe(REFRESH_DISABLED);
    expect(code(await canPublish())).toBe(REFRESH_DISABLED);
    expect(await isCancelActive()).toBe(true);
  });

  it("lets the deployment flag win over stored switches", async () => {
    process.env.DASH_REFRESH_DISABLED = "0";
    process.env.DASH_REFRESH_OPERATOR_IDS = "op-1";
    await updateRefreshControl(operator(), {
      expectedRevision: 0,
      switches: ALL_ON,
      disabledDatasetIds: [],
      reason: "Turn the switches on.",
    });

    for (const value of [undefined, "", "true", "yes", "FALSE", "off"]) {
      if (value === undefined) delete process.env.DASH_REFRESH_DISABLED;
      else process.env.DASH_REFRESH_DISABLED = value;
      expect(code(await canAdmit())).toBe(REFRESH_DISABLED);
      expect(await isCancelActive()).toBe(true);
    }

    await withDisabledFlag(
      () => {
        throw new Error("unreadable");
      },
      async () => {
        expect(code(await canAdmit())).toBe(REFRESH_DISABLED);
        expect(await isCancelActive()).toBe(true);
      },
    );

    for (const value of ["0", "false", " false "]) {
      process.env.DASH_REFRESH_DISABLED = value;
      expect(await canAdmit()).toEqual({ ok: true });
      expect(await isCancelActive()).toBe(false);
    }
  });

  it("keeps each switch independent", async () => {
    process.env.DASH_REFRESH_DISABLED = "0";
    process.env.DASH_REFRESH_OPERATOR_IDS = "op-1";
    let revision = (
      await updateRefreshControl(operator(), {
        expectedRevision: 0,
        switches: ALL_ON,
        disabledDatasetIds: [],
        reason: "Turn the switches on.",
      })
    ).revision;

    for (const key of ALLOW_KEYS) {
      revision = (
        await updateRefreshControl(operator(), {
          expectedRevision: revision,
          switches: { ...ALL_ON, [key]: false },
          disabledDatasetIds: [],
          reason: `Turn ${key} off.`,
        })
      ).revision;
      const got = await allowCodes();
      for (const other of ALLOW_KEYS) {
        expect(got[other]).toBe(other === key ? REFRESH_PAUSED : undefined);
      }
      expect(got.cancel).toBe(false);
    }

    await updateRefreshControl(operator(), {
      expectedRevision: revision,
      switches: { ...ALL_ON, cancelActive: true },
      disabledDatasetIds: ["ds-off"],
      reason: "Cancel active work and stop one dataset.",
    });
    expect(await allowCodes()).toMatchObject({ cancel: true, admission: undefined, publication: undefined });
    expect(code(await canAdmit("ds-off"))).toBe(REFRESH_DISABLED);
    expect(code(await canPublish("ds-off"))).toBe(REFRESH_DISABLED);
    expect(await canAdmit("ds-on")).toEqual({ ok: true });
  });

  it("rejects a person who is not on the operator path", async () => {
    process.env.DASH_REFRESH_DISABLED = "0";
    process.env.DASH_REFRESH_OPERATOR_IDS = "op-1";
    const write = {
      expectedRevision: 0,
      switches: ALL_ON,
      disabledDatasetIds: [] as string[],
      reason: "Turn the switches on.",
    };
    const actors: RefreshActor[] = [
      { kind: "session", userId: "op-1", orgRole: "admin" },
      { kind: "session", userId: "member-1", orgRole: "member" },
      { kind: "workspace", userId: "op-1", workspaceRole: "owner" },
      { kind: "workspace", userId: "editor-1", workspaceRole: "editor" },
      { kind: "workspace", userId: "viewer-1", workspaceRole: "viewer" },
      { kind: "mcp", userId: "op-1", scopes: ["read", "write", "mcp"] },
      { kind: "deployment-operator", userId: "other-op" },
    ];
    for (const actor of actors) {
      await expect(updateRefreshControl(actor, write)).rejects.toMatchObject({ code: "refresh_control_forbidden" });
      await expect(readRefreshControl(actor)).rejects.toMatchObject({ code: "refresh_control_forbidden" });
    }
    expect(await (await refreshControls()).countDocuments({})).toBe(0);

    await withOperatorFlag(
      () => {
        throw new Error("unreadable");
      },
      async () => {
        await expect(updateRefreshControl(operator(), write)).rejects.toMatchObject({
          code: "refresh_control_forbidden",
        });
      },
    );

    const stored = await updateRefreshControl(operator(), write);
    expect(stored).toMatchObject({ revision: 1, actorId: "op-1", reason: "Turn the switches on." });
    expect(Number.isFinite(Date.parse(stored.changedAt))).toBe(true);
    await expect(
      updateRefreshControl(operator(), { ...write, expectedRevision: 0, reason: "Again." }),
    ).rejects.toMatchObject({ code: "refresh_control_conflict" });
    await expect(
      updateRefreshControl(operator(), { ...write, expectedRevision: 9, reason: "Stale." }),
    ).rejects.toMatchObject({ code: "refresh_control_conflict" });
    await expect(
      updateRefreshControl(operator(), { ...write, expectedRevision: 1, reason: "   ", disabledDatasetIds: ["ds-1", "ds-1"] }),
    ).rejects.toMatchObject({ code: "refresh_control_invalid" });
    expect((await readRefreshControl(operator())).state).toBe("ready");
    expect((await readRefreshControl(operator()) as { control: { revision: number } }).control.revision).toBe(1);
  });

  it("returns refresh_paused when an operator stops new work", async () => {
    process.env.DASH_REFRESH_DISABLED = "0";
    process.env.DASH_REFRESH_OPERATOR_IDS = "op-1";
    const opened = await updateRefreshControl(operator(), {
      expectedRevision: 0,
      switches: ALL_ON,
      disabledDatasetIds: ["ds-keep"],
      reason: "Turn the switches on.",
    });
    const paused = await pauseNewWork(operator(), { expectedRevision: opened.revision, reason: "Stop new work." });
    expect(paused.switches).toMatchObject({
      webhookIntake: false,
      scheduling: false,
      admission: false,
      claims: false,
      publication: true,
      cancelActive: false,
    });
    expect(paused.disabledDatasetIds).toEqual(["ds-keep"]);
    expect(paused.reason).toBe("Stop new work.");
    expect(code(await canAdmit())).toBe(REFRESH_PAUSED);
    expect(code(await canClaim())).toBe(REFRESH_PAUSED);
    expect(code(await canAcceptWebhook())).toBe(REFRESH_PAUSED);
    expect(code(await canSchedule())).toBe(REFRESH_PAUSED);
    expect(await canPublish()).toEqual({ ok: true });
    expect(await isCancelActive()).toBe(false);

    const stopped = await emergencyStop(operator(), { expectedRevision: paused.revision, reason: "Stop active work." });
    expect(stopped.switches.cancelActive).toBe(true);
    expect(stopped.switches.publication).toBe(false);
    expect(code(await canAdmit())).toBe(REFRESH_PAUSED);
    expect(code(await canClaim())).toBe(REFRESH_PAUSED);
    expect(code(await canPublish())).toBe(REFRESH_PAUSED);
    expect(await isCancelActive()).toBe(true);
  });

  it("returns refresh_disabled when the database cannot be read", async () => {
    process.env.DASH_REFRESH_DISABLED = "0";
    const uri = process.env.MONGODB_URI;
    await closeDb();
    process.env.MONGODB_URI = "not-a-uri";
    try {
      expect(code(await canAdmit())).toBe(REFRESH_DISABLED);
      expect(code(await canClaim())).toBe(REFRESH_DISABLED);
      expect(await isCancelActive()).toBe(true);
    } finally {
      process.env.MONGODB_URI = uri;
      await closeDb();
    }
  });
});

async function withEnvFlag(name: string, read: () => string | undefined, fn: () => Promise<void>): Promise<void> {
  const original = process.env;
  const proxy = new Proxy(original, {
    get(target, prop, receiver) {
      if (prop === name) return read();
      return Reflect.get(target, prop, receiver);
    },
  });
  Object.defineProperty(process, "env", { configurable: true, value: proxy });
  try {
    await fn();
  } finally {
    Object.defineProperty(process, "env", { configurable: true, value: original });
  }
}

function withDisabledFlag(read: () => string | undefined, fn: () => Promise<void>): Promise<void> {
  return withEnvFlag("DASH_REFRESH_DISABLED", read, fn);
}

function withOperatorFlag(read: () => string | undefined, fn: () => Promise<void>): Promise<void> {
  return withEnvFlag("DASH_REFRESH_OPERATOR_IDS", read, fn);
}
