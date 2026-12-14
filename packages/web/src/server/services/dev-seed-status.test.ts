import { describe, expect, it } from "vitest";
import {
  afterRequestTurn,
  freshErasePlan,
  isDatabaseUnavailable,
  nextSeedProgress,
  otherSourceOwnsTarget,
  ownedAfterErase,
  ownedSeedTargets,
  reserveSeedTarget,
  seedRunFailed,
  type SeedProgress,
} from "./dev-seed.ts";

describe("seedRunFailed", () => {
  it("does not let a finished domain hide a failure after its database drops", () => {
    const assignments = [
      { domain: "app", sourceId: "pg" },
      { domain: "billing", sourceId: "pg" },
      { domain: "finance", sourceId: "bq" },
    ];
    const unavailable = new Set(["pg"]);
    const done = new Set(["app"]);
    expect(seedRunFailed(assignments, unavailable, done, new Set())).toBe(true);
  });

  it("keeps a write failure after that source later becomes unavailable", () => {
    const assignments = [
      { domain: "app", sourceId: "pg" },
      { domain: "finance", sourceId: "bq" },
      { domain: "product", sourceId: "bq" },
    ];
    const unavailable = new Set(["bq"]);
    const done = new Set(["app"]);
    expect(seedRunFailed(assignments, unavailable, done, new Set(["finance"]))).toBe(true);
  });

  it("succeeds when the remaining sources finish and the missing database is skipped", () => {
    const assignments = [
      { domain: "app", sourceId: "pg" },
      { domain: "finance", sourceId: "bq" },
    ];
    expect(seedRunFailed(assignments, new Set(["bq"]), new Set(["app"]), new Set())).toBe(false);
  });

  it("does not fail a domain that another source owns", () => {
    const assignments = [{ domain: "app", sourceId: "copy" }];
    expect(seedRunFailed(assignments, new Set(), new Set(), new Set(), new Set(["copy\0app"]))).toBe(false);
    expect(seedRunFailed(assignments, new Set(), new Set(), new Set(["app"]), new Set(["copy\0app"]))).toBe(true);
  });
});

const sharedTarget = "postgres://db.example:5432/fernway";

function owner(sourceId: string, sourceName: string, domain: "app" | "billing", target: string | null) {
  return {
    sourceId,
    sourceName,
    kind: "postgres",
    domain,
    label: domain === "app" ? "Product database" : "Billing",
    namespace: `fernway_${domain}`,
    target,
  };
}

describe("fresh erase scope", () => {
  const writer = owner("old", "Warehouse old", "app", sharedTarget);
  const copy = owner("new", "Warehouse copy", "app", sharedTarget);
  const other = owner("other", "Warehouse B", "app", "postgres://db.example:5432/other");

  it("erases only the source that owns the database", () => {
    expect(ownedSeedTargets([writer, copy], "new")).toEqual([]);
    expect(ownedSeedTargets([writer, copy], "old")).toEqual([writer]);
    expect(ownedSeedTargets([writer, other]).map((item) => item.sourceId)).toEqual(["old", "other"]);
    expect(ownedSeedTargets([writer, other], undefined).map((item) => item.sourceId)).toEqual(["old", "other"]);
    expect(otherSourceOwnsTarget([writer, copy], "app", sharedTarget, "new")).toBe(true);
    expect(otherSourceOwnsTarget([writer, copy], "app", sharedTarget, "old")).toBe(false);
    expect(otherSourceOwnsTarget([writer, copy], "app", null, "new")).toBe(false);
  });

  it("keeps two sources apart when the target has no name", () => {
    const first = owner("a", "A", "app", null);
    const second = owner("b", "B", "app", null);
    expect(ownedSeedTargets([first, second]).map((item) => item.sourceId)).toEqual(["a", "b"]);
    expect(ownedSeedTargets([first, second], "b")).toEqual([second]);
  });

  it("lists the owner when the selected source shares that database", () => {
    const plan = freshErasePlan([writer, copy, other], "new", sharedTarget);
    expect(plan.targets).toEqual([]);
    expect(plan.kept).toEqual([{ label: "Product database", ownerName: "Warehouse old" }]);
    expect(freshErasePlan([writer, other], undefined, null).targets.map((item) => item.sourceId)).toEqual(["old", "other"]);
    expect(freshErasePlan([writer, other], "other", other.target).kept).toEqual([]);
    expect(freshErasePlan([writer, other], "other", other.target).targets).toEqual([other]);
  });

  it("drops co-owner records only after the owned rows are removed", () => {
    expect(ownedAfterErase([writer, copy, other], [writer], [], "old").map((item) => item.sourceId)).toEqual(["other"]);
    expect(ownedAfterErase([writer, copy], [], [], "new").map((item) => item.sourceId)).toEqual(["old"]);
    expect(ownedAfterErase([writer, other], [], [writer], "old").map((item) => item.sourceId)).toEqual(["old", "other"]);
    expect(ownedAfterErase([writer, copy, other], [writer, other], [], undefined)).toEqual([]);
  });
});

describe("nextSeedProgress", () => {
  it("shows each batch, then keeps the verified table total", () => {
    let state: SeedProgress = { committed: 0, inflight: 0 };
    const shown: number[] = [];
    for (const rows of [400, 1]) {
      const next = nextSeedProgress(state, "batch", rows);
      state = { committed: next.committed, inflight: next.inflight };
      shown.push(next.shown);
    }
    const verified = nextSeedProgress(state, "table", 401);
    state = { committed: verified.committed, inflight: verified.inflight };
    shown.push(verified.shown);
    const second = nextSeedProgress(state, "batch", 10);
    shown.push(second.shown);
    shown.push(nextSeedProgress({ committed: second.committed, inflight: second.inflight }, "table", 10).shown);
    expect(shown).toEqual([400, 401, 401, 411, 411]);
  });
});

describe("reserveSeedTarget", () => {
  it("writes one domain once when two sources share a database", () => {
    const reserved = new Set<string>();
    expect(reserveSeedTarget(reserved, "app", "postgres://db.example:5432/fernway", "old")).toBe(true);
    expect(reserveSeedTarget(reserved, "app", "postgres://db.example:5432/fernway", "new")).toBe(false);
    expect(reserveSeedTarget(reserved, "billing", "postgres://db.example:5432/fernway", "new")).toBe(true);
    expect(reserveSeedTarget(reserved, "app", "postgres://db.example:5432/other", "new")).toBe(true);
    expect(reserveSeedTarget(reserved, "app", null, "a")).toBe(true);
    expect(reserveSeedTarget(reserved, "app", null, "b")).toBe(true);
  });
});

describe("afterRequestTurn", () => {
  it("does not run the seed task in the current microtask queue", async () => {
    let ran = false;
    const pending = afterRequestTurn().then(() => {
      ran = true;
    });
    await Promise.resolve();
    expect(ran).toBe(false);
    await pending;
    expect(ran).toBe(true);
  });
});

describe("isDatabaseUnavailable", () => {
  it("treats a refused connection and a missing database as not there", () => {
    const wrapped = new TypeError("fetch failed");
    wrapped.cause = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:59991"), { code: "ECONNREFUSED" });
    expect(isDatabaseUnavailable(wrapped)).toBe(true);
    expect(isDatabaseUnavailable(Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:59991"), { code: "ECONNREFUSED" }))).toBe(true);
    expect(isDatabaseUnavailable(Object.assign(new Error("getaddrinfo ENOTFOUND warehouse.example"), { code: "ENOTFOUND" }))).toBe(true);
    expect(isDatabaseUnavailable(Object.assign(new Error("database \"fernway\" does not exist"), { code: "3D000" }))).toBe(true);
    const project = new Error("BigQuery API: Not found: Project dash");
    project.name = "BigQueryHttpError";
    Object.assign(project, { status: 404 });
    expect(isDatabaseUnavailable(project)).toBe(true);
  });

  it("treats a timeout or a reset on a live source as a failure", () => {
    expect(isDatabaseUnavailable(new Error("BigQuery request timed out after 10000 ms"))).toBe(false);
    expect(isDatabaseUnavailable(Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }))).toBe(false);
    expect(isDatabaseUnavailable(Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" }))).toBe(false);
    const timeout = new Error("The operation timed out");
    timeout.name = "TimeoutError";
    expect(isDatabaseUnavailable(timeout)).toBe(false);
    const unavailable = new Error("BigQuery API: The service is unavailable");
    unavailable.name = "BigQueryHttpError";
    Object.assign(unavailable, { status: 503 });
    expect(isDatabaseUnavailable(unavailable)).toBe(false);
  });
});
