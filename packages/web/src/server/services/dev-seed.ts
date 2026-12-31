import { randomUUID } from "node:crypto";
import type { ConnectionConfig, MongoConnectionConfig, PublicUser } from "@dash/core";
import { resolveMongoTarget } from "@dash/adapter-mongodb";
import { ConnectionString } from "mongodb-connection-string-url";
import type { PlanSource, SeedDomainKey, SeedPlan, SeedSize } from "@dash/seed";
import { dashboards, settingsCollection, workspaces } from "../db.ts";
import { getEnv } from "../env.ts";
import { ServerClosingError, isServerClosing, onServerClose } from "../shutdown.ts";
import { createDashboard, deleteDashboard } from "./dashboards.ts";
import { ConnectionNotAllowedError } from "../tenancy/connections.ts";
import { organizationKey } from "../tenancy/context.ts";
import { isDashDatabaseName } from "../tenancy/names.ts";
import { getDataSourceConfig, listDataSources, type DataSourceAccess } from "./data-sources.ts";
import { createWorkspace } from "./workspaces.ts";

/**
 * Demo seeding: writes the Fernway sample company into the data
 * sources an admin configured, then adds dashboards on that data.
 *
 * The run happens in this process after the request returns. The state
 * document in `settings` holds the progress, so the Settings page can poll
 * it and a second run cannot start at the same time.
 *
 * Start fresh erases the recorded sample data, then seeds the same target.
 */

export const DEV_SEED_WORKSPACE = "Fernway";

/** A run whose heartbeat is older than this is treated as stopped. */
const STALE_MS = 5 * 60_000;

/** A running task refreshes its heartbeat this often, apart from progress. */
const HEARTBEAT_MS = 30_000;

export interface SeedProgress {
  committed: number;
  inflight: number;
}

/**
 * Row count for one domain.
 * A batch adds unverified rows. A verified table replaces those rows.
 */
export function nextSeedProgress(state: SeedProgress, kind: "batch" | "table", rows: number): SeedProgress & { shown: number } {
  if (kind === "batch") {
    const inflight = state.inflight + rows;
    return { committed: state.committed, inflight, shown: state.committed + inflight };
  }
  const committed = state.committed + rows;
  return { committed, inflight: 0, shown: committed };
}

/**
 * Resolves on a later turn, after the current microtasks.
 * The seed task waits on this so the POST can return first.
 */
export function afterRequestTurn(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

export type DevSeedStatus = "idle" | "running" | "succeeded" | "failed";
export type DevSeedAction = "seed" | "remove" | "fresh";
export type DevSeedPhase = "erasing" | "seeding";
export type DevSeedStepStatus = "pending" | "running" | "done" | "failed" | "skipped";

export interface DevSeedStep {
  domain: SeedDomainKey;
  label: string;
  sourceId: string;
  sourceName: string;
  kind: string;
  namespace: string;
  status: DevSeedStepStatus;
  rows: number;
  error: string | null;
  /** Erase steps come before seed steps in one fresh run. */
  phase?: "erase" | "seed";
}

interface OwnedTarget {
  sourceId: string;
  sourceName: string;
  kind: string;
  domain: SeedDomainKey;
  label: string;
  namespace: string;
  /** Engine, host, and database at seed time, with no credentials. */
  target: string | null;
}

interface DevSeedDoc {
  _id: "dev-seed";
  /** The run that holds the claim. A state write from another run is ignored. */
  runId: string | null;
  status: DevSeedStatus;
  action: DevSeedAction | null;
  /** The active half of a fresh run. Null for a seed or a removal. */
  phase: DevSeedPhase | null;
  size: SeedSize | null;
  asOf: string | null;
  startedBy: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  heartbeatAt: string | null;
  error: string | null;
  steps: DevSeedStep[];
  workspaceId: string | null;
  dashboardIds: string[];
  owned: OwnedTarget[];
}

export interface DevSeedState {
  status: DevSeedStatus;
  action: DevSeedAction | null;
  phase: DevSeedPhase | null;
  size: SeedSize | null;
  asOf: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  steps: DevSeedStep[];
  workspaceId: string | null;
  dashboards: { id: string; name: string }[];
  hasSeedData: boolean;
}

export class DevSeedError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "DevSeedError";
    this.status = status;
    this.code = code;
  }
}

type SeedModule = typeof import("@dash/seed");
let seedModule: Promise<SeedModule> | undefined;

/** The generator and writers load only when a demo run needs them. */
function loadSeed(): Promise<SeedModule> {
  seedModule ??= import("@dash/seed");
  return seedModule;
}

export function devSeedEnabled(): boolean {
  return getEnv().demoEnvironment;
}

function stateCollection() {
  return settingsCollection<DevSeedDoc>("settings");
}

function emptyDoc(): DevSeedDoc {
  return {
    _id: "dev-seed",
    runId: null,
    status: "idle",
    action: null,
    phase: null,
    size: null,
    asOf: null,
    startedBy: null,
    startedAt: null,
    finishedAt: null,
    heartbeatAt: null,
    error: null,
    steps: [],
    workspaceId: null,
    dashboardIds: [],
    owned: [],
  };
}

async function readDoc(): Promise<DevSeedDoc> {
  return (await (await stateCollection()).findOne({ _id: "dev-seed" })) ?? emptyDoc();
}

function isStale(doc: DevSeedDoc): boolean {
  return doc.status === "running" && (!doc.heartbeatAt || Date.now() - Date.parse(doc.heartbeatAt) > STALE_MS);
}

export async function getDevSeedState(): Promise<DevSeedState> {
  const doc = await readDoc();
  const status: DevSeedStatus = isStale(doc) ? "failed" : doc.status;
  const rows = doc.dashboardIds.length
    ? await (await dashboards()).find({ _id: { $in: doc.dashboardIds } }).project<{ _id: string; name: string }>({ name: 1 }).toArray()
    : [];
  const names = new Map(rows.map((row) => [row._id, row.name]));
  return {
    status,
    action: doc.action,
    phase: doc.phase ?? null,
    size: doc.size,
    asOf: doc.asOf,
    startedAt: doc.startedAt,
    finishedAt: doc.finishedAt,
    error: isStale(doc) ? "The run stopped before it finished. Start it again." : doc.error,
    steps: doc.steps,
    workspaceId: doc.workspaceId,
    dashboards: doc.dashboardIds.flatMap((id) => (names.has(id) ? [{ id, name: names.get(id)! }] : [])),
    hasSeedData: doc.owned.length > 0 || doc.dashboardIds.length > 0,
  };
}

function normalizeHost(host: string): string {
  // `localhost.` and `db.internal.` name the same hosts without the final dot.
  const lower = host.toLowerCase().replace(/\.(?=:\d+$|$)/, "");
  const withPort = /:\d+$/.test(lower) ? lower : `${lower}:27017`;
  return withPort.replace(/^(localhost|\[::1\]):/, "127.0.0.1:");
}

function hostsOf(uri: string): string[] {
  try {
    return new ConnectionString(uri).hosts.map(normalizeHost);
  } catch {
    return [];
  }
}

/** True when a MongoDB data source points at the Dash app database. */
export function isAppDatabase(config: MongoConnectionConfig): boolean {
  const env = getEnv();
  let target: ReturnType<typeof resolveMongoTarget>;
  try {
    target = resolveMongoTarget(config);
  } catch {
    return false;
  }
  if (!isDashDatabaseName(target.database)) return false;
  const app = new Set([env.mongoUri, env.dataDatabase?.uri].flatMap((uri) => (uri ? hostsOf(uri) : [])));
  return hostsOf(target.uri).some((host) => app.has(host));
}

async function planSources(access: DataSourceAccess): Promise<{ sources: PlanSource[]; configs: Map<string, ConnectionConfig> }> {
  const records = await listDataSources(access);
  const configs = new Map<string, ConnectionConfig>();
  const sources: PlanSource[] = [];
  for (const record of records) {
    let config: ConnectionConfig | undefined;
    try {
      config = await getDataSourceConfig(access, record.id);
    } catch (error) {
      // A config saved with another DASH_SECRET cannot be read.
      const refusal =
        error instanceof ConnectionNotAllowedError ? error.message : "Dash cannot read the saved connection settings.";
      sources.push({ id: record.id, name: record.name, kind: record.kind, createdAt: record.createdAt, updatedAt: record.updatedAt, refusal });
      continue;
    }
    if (!config) continue;
    configs.set(record.id, config);
    sources.push({
      id: record.id,
      name: record.name,
      kind: record.kind,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      ...(config.kind === "mongodb" && isAppDatabase(config)
        ? { refusal: "This source is the Dash app database. Point it at a different database." }
        : {}),
    });
  }
  return { sources, configs };
}

const NO_TARGETS = "Add a Postgres, MongoDB, BigQuery, Neo4j, Oracle, or MySQL data source first.";

function cleanSourceId(sourceId: string | undefined): string | undefined {
  const trimmed = sourceId?.trim();
  return trimmed ? trimmed : undefined;
}

function assertSeedTarget(seed: SeedModule, sources: PlanSource[], sourceId: string | undefined): void {
  if (!sourceId) return;
  const source = sources.find((item) => item.id === sourceId);
  if (!source) throw new DevSeedError(404, "source_not_found", "That data source does not exist.");
  if (source.refusal) throw new DevSeedError(400, "source_refused", source.refusal);
  if (!seed.isSeedableKind(source.kind)) {
    throw new DevSeedError(400, "source_unsupported", "This data source kind has no seed writer yet.");
  }
}

export async function getDevSeedPlan(access: DataSourceAccess, size: SeedSize, sourceId?: string): Promise<SeedPlan> {
  const seed = await loadSeed();
  const { sources } = await planSources(access);
  const selected = cleanSourceId(sourceId);
  assertSeedTarget(seed, sources, selected);
  return seed.planSeed(sources, size, selected);
}

/** The sample data a fresh start erases for the chosen target. */
export async function getDevSeedErasePreview(access: DataSourceAccess, sourceId?: string): Promise<DevSeedErasePreview> {
  const selected = cleanSourceId(sourceId);
  const doc = await readDoc();
  let selectedTarget: string | null = null;
  if (selected) {
    const seed = await loadSeed();
    const { configs } = await planSources(access);
    const config = configs.get(selected);
    selectedTarget = config ? seed.seedTarget(config) : null;
  }
  const plan = freshErasePlan(doc.owned, selected, selectedTarget);
  return {
    targets: plan.targets.map((item) => ({
      sourceId: item.sourceId,
      sourceName: item.sourceName,
      domain: item.domain,
      label: item.label,
      namespace: item.namespace,
    })),
    kept: plan.kept,
  };
}

/** The active run of each organization in this process. */
const currentRuns = new Map<string, { run: Promise<void>; abort: AbortController }>();

/**
 * True while a seed run, a fresh start, or a removal is active.
 * Data source edits wait for it, so a run never acts on a connection that changed under it.
 */
export async function isDevSeedRunning(): Promise<boolean> {
  if (!devSeedEnabled()) return false;
  if (currentRuns.has(organizationKey())) return true;
  const doc = await readDoc();
  return doc.status === "running" && !isStale(doc);
}

onServerClose(async () => {
  const runs = [...currentRuns.values()];
  for (const { abort } of runs) abort.abort(new ServerClosingError());
  await Promise.all(runs.map(({ run }) => run.catch(() => undefined)));
});

/**
 * Claims the state document for a new run. Returns null when a run is
 * active. A run in this process is never taken over, even when its
 * heartbeat looks old.
 */
async function claim(action: DevSeedAction, user: PublicUser, patch: Partial<DevSeedDoc>): Promise<DevSeedDoc | null> {
  if (currentRuns.has(organizationKey())) return null;
  const collection = await stateCollection();
  const { _id: _ignored, ...initial } = emptyDoc();
  await collection.updateOne({ _id: "dev-seed" }, { $setOnInsert: initial }, { upsert: true });
  const now = new Date().toISOString();
  const staleBefore = new Date(Date.now() - STALE_MS).toISOString();
  return collection.findOneAndUpdate(
    { _id: "dev-seed", $or: [{ status: { $ne: "running" } }, { heartbeatAt: { $lt: staleBefore } }] },
    {
      $set: {
        runId: randomUUID(),
        status: "running",
        action,
        startedBy: user.id,
        startedAt: now,
        heartbeatAt: now,
        finishedAt: null,
        error: null,
        phase: null,
        ...patch,
      },
    },
    { returnDocument: "after" },
  );
}

type Update = (set: Record<string, unknown>) => Promise<void>;

/**
 * State writes for one run. After another run takes over, a write matches
 * nothing and `onLost` stops this run before its next write to a source.
 */
function updater(runId: string, onLost: () => void): Update {
  return async (set) => {
    const result = await (await stateCollection()).updateOne(
      { _id: "dev-seed", runId },
      { $set: { ...set, heartbeatAt: new Date().toISOString() } },
    );
    if (result.matchedCount === 0) onLost();
  };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The engine refused the connection, or the name did not resolve. A timeout is not in this set. */
const UNREACHABLE_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"]);

/** Postgres: the named database does not exist. */
const POSTGRES_MISSING = new Set(["3D000"]);

function causes(error: unknown): unknown[] {
  const seen = new Set<unknown>();
  const pending = [error];
  const found: unknown[] = [];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined || current === null || seen.has(current)) continue;
    seen.add(current);
    found.push(current);
    if (typeof current !== "object") continue;
    if ("cause" in current) pending.push(current.cause);
    if ("errors" in current && Array.isArray(current.errors)) pending.push(...current.errors);
  }
  return found;
}

/**
 * True when the engine or its database is not there. A timeout, a reset, or a
 * missing schema is not this case. The writer creates a missing schema.
 */
export function isDatabaseUnavailable(error: unknown): boolean {
  for (const item of causes(error)) {
    if (typeof item !== "object" || item === null) continue;
    const code = "code" in item && typeof item.code === "string" ? item.code : "";
    if (UNREACHABLE_CODES.has(code) || POSTGRES_MISSING.has(code)) return true;
    const name = "name" in item && typeof item.name === "string" ? item.name : "";
    const status = "status" in item && typeof item.status === "number" ? item.status : 0;
    const text = item instanceof Error ? item.message : "";
    // A missing dataset is a normal 404. A missing project is not.
    if (name === "BigQueryHttpError" && status === 404 && /not found: project/i.test(text)) return true;
    if (/ECONNREFUSED|ENOTFOUND|getaddrinfo/i.test(text)) return true;
  }
  return false;
}

const UNAVAILABLE_STEP = "This database is not available.";
const SAME_TARGET_STEP = "Another source already writes this database.";

/**
 * True when this source should write the domain.
 * A later source with the same engine, host, and database does not write again.
 * A target that cannot be named stays on its own source, so two unknown targets do not collapse.
 */
export function reserveSeedTarget(reserved: Set<string>, domain: string, target: string | null, sourceId: string): boolean {
  const key = `${domain}\0${target ?? `source:${sourceId}`}`;
  if (reserved.has(key)) return false;
  reserved.add(key);
  return true;
}

/**
 * A run fails when an attempted domain did not finish, or when a write failed.
 * A domain that finished before its database dropped stays in `done`, but it
 * leaves the attempted set. That success must not hide a failure on another source.
 */
export function seedRunFailed(
  assignments: readonly { domain: string; sourceId: string }[],
  unavailable: ReadonlySet<string>,
  done: ReadonlySet<string>,
  writeFailures: ReadonlySet<string>,
  excused: ReadonlySet<string> = new Set(),
): boolean {
  if (writeFailures.size > 0) return true;
  return assignments.some((item) => !unavailable.has(item.sourceId) && !done.has(item.domain) && !excused.has(`${item.sourceId}\0${item.domain}`));
}

/** The first record for one engine, host, and database owns the rows. A nameless target stays with its source. */
export function physicalSeedKey(domain: string, target: string | null, sourceId: string): string {
  return `${domain}\0${target ?? `source:${sourceId}`}`;
}

/** Records whose source is the owner of that physical target. With no source id, every owner is in scope. */
export function ownedSeedTargets<T extends { sourceId: string; domain: string; target: string | null }>(
  owned: readonly T[],
  sourceId?: string,
): T[] {
  const ownerByKey = new Map<string, string>();
  for (const item of owned) {
    const key = physicalSeedKey(item.domain, item.target, item.sourceId);
    if (!ownerByKey.has(key)) ownerByKey.set(key, item.sourceId);
  }
  const inScope = sourceId ? owned.filter((item) => item.sourceId === sourceId) : owned;
  return inScope.filter((item) => ownerByKey.get(physicalSeedKey(item.domain, item.target, item.sourceId)) === item.sourceId);
}

/** True when an earlier source owns this domain on the same engine, host, and database. */
export function otherSourceOwnsTarget(
  owned: readonly { sourceId: string; domain: string; target: string | null }[],
  domain: string,
  target: string | null,
  sourceId: string,
): boolean {
  if (target === null) return false;
  for (const item of owned) {
    if (item.domain !== domain || item.target !== target) continue;
    return item.sourceId !== sourceId;
  }
  return false;
}

export interface FreshEraseKept {
  label: string;
  ownerName: string;
}

export interface DevSeedErasePreview {
  targets: { sourceId: string; sourceName: string; domain: SeedDomainKey; label: string; namespace: string }[];
  kept: FreshEraseKept[];
}

/** What a fresh start erases, and which domains another source owns. */
export function freshErasePlan<T extends OwnedTarget>(
  owned: readonly T[],
  sourceId: string | undefined,
  selectedTarget: string | null,
): { targets: T[]; kept: FreshEraseKept[] } {
  const targets = ownedSeedTargets(owned, sourceId);
  const kept: FreshEraseKept[] = [];
  if (sourceId && selectedTarget) {
    const seen = new Set<string>();
    for (const item of ownedSeedTargets(owned)) {
      if (item.sourceId === sourceId || item.target !== selectedTarget) continue;
      const key = `${item.domain}\0${item.sourceId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      kept.push({ label: item.label, ownerName: item.sourceName });
    }
  }
  return { targets, kept };
}

/**
 * Ownership after an erase.
 * A removed physical target drops every record for that target.
 * A selected source also drops its own records when it does not own the rows.
 * A failed target stays.
 */
export function ownedAfterErase<T extends { sourceId: string; domain: string; target: string | null }>(
  owned: readonly T[],
  removed: readonly T[],
  failed: readonly T[],
  sourceId?: string,
): T[] {
  const removedKeys = new Set(removed.map((item) => physicalSeedKey(item.domain, item.target, item.sourceId)));
  const failedKeys = new Set(failed.map((item) => physicalSeedKey(item.domain, item.target, item.sourceId)));
  return owned.filter((item) => {
    const key = physicalSeedKey(item.domain, item.target, item.sourceId);
    if (removedKeys.has(key)) return false;
    if (failedKeys.has(key)) return true;
    if (sourceId) return item.sourceId !== sourceId;
    return false;
  });
}

function launch(runId: string, task: (signal: AbortSignal, update: Update) => Promise<void>): void {
  const controller = new AbortController();
  const update = updater(runId, () => controller.abort(new Error("Another seed run took over. This run stopped.")));
  // A long table still needs a heartbeat between batch updates.
  const heartbeat = setInterval(() => void update({}).catch(() => undefined), HEARTBEAT_MS);
  heartbeat.unref?.();
  // The dataset build is synchronous. Run it on a later turn so this POST can return.
  const key = organizationKey();
  const run = afterRequestTurn()
    .then(() => task(controller.signal, update))
    .catch(async (error: unknown) => {
      await update({ status: "failed", error: message(error), finishedAt: new Date().toISOString() }).catch(() => undefined);
    })
    .finally(() => {
      clearInterval(heartbeat);
      if (currentRuns.get(key)?.abort === controller) currentRuns.delete(key);
    });
  currentRuns.set(key, { run, abort: controller });
}

/**
 * Starts a seed run. `planId` must match the plan that the admin confirmed,
 * so a changed source list cannot receive data that nobody reviewed.
 */
export async function startDevSeed(access: DataSourceAccess, user: PublicUser, planId: string, size: SeedSize, sourceId?: string): Promise<DevSeedState> {
  if (isServerClosing()) throw new ServerClosingError();
  const seed = await loadSeed();
  const { sources, configs } = await planSources(access);
  const selected = cleanSourceId(sourceId);
  assertSeedTarget(seed, sources, selected);
  const plan = seed.planSeed(sources, size, selected);
  if (plan.planId !== planId) {
    throw new DevSeedError(409, "plan_changed", "The data sources changed. Review the plan again.");
  }
  if (plan.assignments.length === 0) {
    throw new DevSeedError(400, "no_targets", NO_TARGETS);
  }
  const asOf = seed.defaultAsOf();
  const steps: DevSeedStep[] = plan.assignments.map((item) => ({
    domain: item.domain,
    label: item.label,
    sourceId: item.sourceId,
    sourceName: item.sourceName,
    kind: item.kind,
    namespace: item.namespace,
    status: "pending",
    rows: 0,
    error: null,
    phase: "seed",
  }));
  const claimed = await claim("seed", user, { size, asOf: asOf.toISOString().slice(0, 10), steps });
  if (!claimed?.runId) throw new DevSeedError(409, "busy", "A seed run is already in progress.");

  launch(claimed.runId, (signal, update) => executeSeed({
    user, seed, plan, size, asOf, configs, signal, update,
    stepOffset: 0,
    respectOtherOwners: false,
    keepDashboardsWhenIdle: false,
    startingOwned: claimed.owned,
    workspaceId: claimed.workspaceId,
    dashboardIds: claimed.dashboardIds,
  }));
  return getDevSeedState();
}

interface SeedRunInput {
  user: PublicUser;
  seed: SeedModule;
  plan: SeedPlan;
  size: SeedSize;
  asOf: Date;
  configs: Map<string, ConnectionConfig>;
  signal: AbortSignal;
  update: Update;
  stepOffset: number;
  respectOtherOwners: boolean;
  keepDashboardsWhenIdle: boolean;
  startingOwned: OwnedTarget[];
  workspaceId: string | null;
  dashboardIds: string[];
}

async function executeSeed(input: SeedRunInput): Promise<void> {
  const {
    user, seed, plan, size, asOf, configs, signal, update, stepOffset,
    respectOtherOwners, keepDashboardsWhenIdle, startingOwned,
  } = input;
  let runWorkspaceId = input.workspaceId;
  let runDashboardIds = input.dashboardIds;
  if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("Seed run stopped");
  const dataset = seed.generateDataset({ asOf, size });
  const writers = new Map<string, NonNullable<ReturnType<SeedModule["createSeedWriter"]>>>();
  try {
    for (const item of plan.assignments) {
      if (writers.has(item.sourceId)) continue;
      const writer = seed.createSeedWriter(configs.get(item.sourceId)!);
      if (!writer) throw new Error(`No seed writer for ${item.kind}`);
      writers.set(item.sourceId, writer);
    }
    // Check every target before the first write. A database that is not
    // there is skipped. A timeout on a live source fails that source.
    // The other sources still receive data.
    const unavailable = new Set<string>();
    const failedSources = new Set<string>();
    const writeFailures = new Set<SeedDomainKey>();
    const conflicts: string[] = [];
    const blocked = new Set<number>();
    const excused = new Set<string>();
    for (const [index, item] of plan.assignments.entries()) {
      if (signal.aborted) throw signal.reason;
      const at = index + stepOffset;
      if (unavailable.has(item.sourceId)) {
        await update({ [`steps.${at}.status`]: "skipped", [`steps.${at}.error`]: UNAVAILABLE_STEP });
        continue;
      }
      if (failedSources.has(item.sourceId)) {
        writeFailures.add(item.domain);
        await update({ [`steps.${at}.status`]: "failed", [`steps.${at}.error`]: "This data source did not answer." });
        continue;
      }
      const sourceConfig = configs.get(item.sourceId);
      const ownedTarget = sourceConfig ? seed.seedTarget(sourceConfig) : null;
      // A fresh start must not replace rows that another source owns.
      if (respectOtherOwners && otherSourceOwnsTarget(startingOwned, item.domain, ownedTarget, item.sourceId)) {
        blocked.add(index);
        excused.add(`${item.sourceId}\0${item.domain}`);
        await update({ [`steps.${at}.status`]: "skipped", [`steps.${at}.error`]: SAME_TARGET_STEP });
        continue;
      }
      const domain = dataset.domains.find((entry) => entry.key === item.domain)!;
      try {
        const state = await writers.get(item.sourceId)!.inspect(domain);
        if (state.state === "foreign") conflicts.push(`${item.sourceName}: ${state.conflicts.join(", ")}`);
      } catch (error) {
        if (signal.aborted) throw error;
        if (isDatabaseUnavailable(error)) {
          unavailable.add(item.sourceId);
          await update({ [`steps.${index + stepOffset}.status`]: "skipped", [`steps.${index + stepOffset}.error`]: UNAVAILABLE_STEP });
          continue;
        }
        failedSources.add(item.sourceId);
        writeFailures.add(item.domain);
        await update({ [`steps.${index + stepOffset}.status`]: "failed", [`steps.${index + stepOffset}.error`]: message(error) });
      }
    }
    if (conflicts.length > 0) {
      throw new Error(`Nothing was written. These targets hold data that Dash did not create: ${conflicts.join("; ")}.`);
    }
    if (unavailable.size > 0 && unavailable.size === new Set(plan.assignments.map((item) => item.sourceId)).size) {
      throw new Error("No data source database is available.");
    }

    const owned = [...startingOwned];
    const done = new Set<SeedDomainKey>();
    const succeeded = new Set<string>();
    const reserved = new Set<string>();
    for (const [index, item] of plan.assignments.entries()) {
      if (signal.aborted) throw signal.reason;
      if (blocked.has(index)) continue;
      if (unavailable.has(item.sourceId)) {
        await update({ [`steps.${index + stepOffset}.status`]: "skipped", [`steps.${index + stepOffset}.error`]: UNAVAILABLE_STEP });
        continue;
      }
      if (failedSources.has(item.sourceId)) continue;
      const domain = dataset.domains.find((entry) => entry.key === item.domain)!;
      const target = seed.seedTarget(configs.get(item.sourceId)!);
      if (!reserveSeedTarget(reserved, item.domain, target, item.sourceId)) {
        await update({ [`steps.${index + stepOffset}.status`]: "skipped", [`steps.${index + stepOffset}.error`]: SAME_TARGET_STEP });
        continue;
      }
      await update({ [`steps.${index + stepOffset}.status`]: "running" });
      if (!owned.some((entry) => entry.sourceId === item.sourceId && entry.domain === item.domain && entry.target === target)) {
        owned.push({ sourceId: item.sourceId, sourceName: item.sourceName, kind: item.kind, domain: item.domain, label: item.label, namespace: item.namespace, target });
        await update({ owned });
      }
      try {
        let progressState: SeedProgress = { committed: 0, inflight: 0 };
        let progress = Promise.resolve();
        const publish = (shown: number) => {
          progress = progress.then(() => update({ [`steps.${index + stepOffset}.rows`]: shown })).catch(() => undefined);
        };
        await writers.get(item.sourceId)!.replace(domain, {
          signal,
          size,
          asOf,
          onBatch: (count) => {
            const next = nextSeedProgress(progressState, "batch", count);
            progressState = { committed: next.committed, inflight: next.inflight };
            publish(next.shown);
          },
          onTable: (_table, count) => {
            const next = nextSeedProgress(progressState, "table", count);
            progressState = { committed: next.committed, inflight: next.inflight };
            publish(next.shown);
          },
        });
        await progress;
        done.add(item.domain);
        succeeded.add(`${item.sourceId}\0${item.domain}`);
        await update({ [`steps.${index + stepOffset}.status`]: "done", [`steps.${index + stepOffset}.rows`]: progressState.committed });
      } catch (error) {
        if (signal.aborted) throw error;
        // Inspect can read a missing project as an absent dataset. The
        // create call then reports the missing project. Skip that source.
        if (isDatabaseUnavailable(error)) {
          unavailable.add(item.sourceId);
          await update({ [`steps.${index + stepOffset}.status`]: "skipped", [`steps.${index + stepOffset}.error`]: UNAVAILABLE_STEP });
          continue;
        }
        writeFailures.add(item.domain);
        await update({ [`steps.${index + stepOffset}.status`]: "failed", [`steps.${index + stepOffset}.error`]: message(error) });
      }
    }
    if (done.size === 0 && plan.assignments.length > 0 && plan.assignments.every((item) => unavailable.has(item.sourceId))) {
      throw new Error("No data source database is available.");
    }

    // Dashboards on the domains that were written. Each id is saved as soon
    // as it exists, so a failure part way leaves nothing untracked.
    const targets = new Map<SeedDomainKey, (typeof plan.assignments)[number]>();
    for (const item of plan.assignments) {
      if (!succeeded.has(`${item.sourceId}\0${item.domain}`)) continue;
      if (!targets.has(item.domain)) targets.set(item.domain, item);
    }
    const specs = seed.buildDashboards(asOf, (domain, table) => {
      const item = targets.get(domain);
      return item ? { dataSourceId: item.sourceId, resource: seed.resourceName(item.kind, domain, table) } : null;
    });
    if (keepDashboardsWhenIdle && done.size === 0) {
      const idleFailed = seedRunFailed(plan.assignments, unavailable, done, writeFailures, excused);
      await update({
        status: idleFailed ? "failed" : "succeeded",
        error: idleFailed ? "Some domains failed. The dashboards show the domains that were written." : null,
        finishedAt: new Date().toISOString(),
      });
      return;
    }
    let workspaceId = runWorkspaceId;
    if (!workspaceId || !(await (await workspaces()).findOne({ _id: workspaceId, kind: "shared" }))) {
      workspaceId = (await createWorkspace(user, DEV_SEED_WORKSPACE)).id;
      runWorkspaceId = workspaceId;
      await update({ workspaceId });
    }
    const dashboardIds = [...runDashboardIds];
    for (const id of runDashboardIds) {
      await deleteDashboard(runWorkspaceId ?? workspaceId, id);
      dashboardIds.splice(dashboardIds.indexOf(id), 1);
      await update({ dashboardIds });
    }
    for (const dashboard of specs) {
      const created = await createDashboard({
        workspaceId,
        name: dashboard.name,
        description: dashboard.description,
        widgets: dashboard.widgets,
        createdBy: user.id,
      });
      dashboardIds.push(created.id);
      await update({ dashboardIds });
    }
    const failed = seedRunFailed(plan.assignments, unavailable, done, writeFailures, excused);
    await update({
      status: failed ? "failed" : "succeeded",
      error: failed ? "Some domains failed. The dashboards show the domains that were written." : null,
      finishedAt: new Date().toISOString(),
    });
  } finally {
    await Promise.allSettled([...writers.values()].map((writer) => writer.close()));
  }
}

function asOfDate(seed: SeedModule, value: string | null): Date {
  if (value && /^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(`${value}T00:00:00.000Z`);
  return seed.defaultAsOf();
}

/** Replace the seeded dashboards with widgets for the domains that remain. */
async function replaceSeedDashboards(
  seed: SeedModule,
  user: PublicUser,
  workspaceId: string,
  asOf: Date,
  owned: readonly OwnedTarget[],
  existingIds: readonly string[],
  update: Update,
): Promise<void> {
  const dashboardIds = [...existingIds];
  for (const id of existingIds) {
    await deleteDashboard(workspaceId, id);
    dashboardIds.splice(dashboardIds.indexOf(id), 1);
    await update({ dashboardIds });
  }
  const targets = new Map<SeedDomainKey, OwnedTarget>();
  for (const item of owned) {
    if (!targets.has(item.domain)) targets.set(item.domain, item);
  }
  const specs = seed.buildDashboards(asOf, (domain, table) => {
    const item = targets.get(domain);
    if (!item || !seed.isSeedableKind(item.kind)) return null;
    return { dataSourceId: item.sourceId, resource: seed.resourceName(item.kind, domain, table) };
  });
  for (const dashboard of specs) {
    const created = await createDashboard({
      workspaceId,
      name: dashboard.name,
      description: dashboard.description,
      widgets: dashboard.widgets,
      createdBy: user.id,
    });
    dashboardIds.push(created.id);
    await update({ dashboardIds });
  }
}

function pendingSteps(
  items: readonly { domain: SeedDomainKey; label: string; sourceId: string; sourceName: string; kind: string; namespace: string }[],
  phase: "erase" | "seed",
): DevSeedStep[] {
  return items.map((item) => ({
    domain: item.domain,
    label: item.label,
    sourceId: item.sourceId,
    sourceName: item.sourceName,
    kind: item.kind,
    namespace: item.namespace,
    status: "pending",
    rows: 0,
    error: null,
    phase,
  }));
}

interface RemovalRun {
  user: PublicUser;
  seed: SeedModule;
  scope: OwnedTarget[];
  selected: string | undefined;
  claimed: DevSeedDoc;
  signal: AbortSignal;
  update: Update;
  /** Keep the ownership marker when user tables remain, so the seed can write. */
  retainOwnership: boolean;
  access: DataSourceAccess;
}

/** Drops the owned targets in scope. It saves the ownership record before it edits dashboards. */
async function executeRemoval(input: RemovalRun): Promise<{ owned: OwnedTarget[]; failed: OwnedTarget[] }> {
  const { user, seed, scope, selected, claimed, signal, update, retainOwnership, access } = input;
  const failed: OwnedTarget[] = [];
  const removed: OwnedTarget[] = [];
  for (const [index, item] of scope.entries()) {
    await update({ [`steps.${index}.status`]: "running" });
    if (signal.aborted) throw signal.reason;
    // Read the sources again for each step, so an edit during the run is seen.
    const { configs } = await planSources(access);
    // Act only on the target that received the data. The source that
    // seeded it comes first. Another source with the same target also
    // works, for example a source that someone deleted and added again.
    const own = configs.get(item.sourceId);
    const config =
      own && seed.seedTarget(own) === item.target
        ? own
        : [...configs.values()].find((candidate) => item.target !== null && seed.seedTarget(candidate) === item.target);
    if (!config) {
      failed.push(item);
      await update({
        [`steps.${index}.status`]: "failed",
        [`steps.${index}.error`]: own
          ? `This data source now points somewhere else. Restore its connection to ${item.target ?? "the seeded target"}, then remove again.`
          : `No data source points at ${item.target ?? "the seeded target"} now. Add one, then remove again.`,
      });
      continue;
    }
    const writer = seed.createSeedWriter(config);
    try {
      if (!writer) throw new Error(`No seed writer for ${config.kind}`);
      await writer.remove(item.domain, retainOwnership ? { retainOwnership: true } : undefined);
      removed.push(item);
      await update({ [`steps.${index}.status`]: "done" });
    } catch (error) {
      failed.push(item);
      await update({ [`steps.${index}.status`]: "failed", [`steps.${index}.error`]: message(error) });
    } finally {
      await writer?.close().catch(() => undefined);
    }
  }
  const owned = ownedAfterErase(claimed.owned, removed, failed, selected);
  const removedAny = owned.length < claimed.owned.length;
  // Save the ownership record before the dashboard edit. A dashboard error must not restore a dropped source.
  await update({ owned });
  if (!selected || (removedAny && owned.length === 0)) {
    if (claimed.workspaceId) {
      const dashboardIds = [...claimed.dashboardIds];
      for (const id of claimed.dashboardIds) {
        await deleteDashboard(claimed.workspaceId, id);
        dashboardIds.splice(dashboardIds.indexOf(id), 1);
        await update({ dashboardIds });
      }
    }
  } else if (selected && removedAny && claimed.workspaceId) {
    await replaceSeedDashboards(seed, user, claimed.workspaceId, asOfDate(seed, claimed.asOf), owned, claimed.dashboardIds, update);
  }
  return { owned, failed };
}

/**
 * Drops seeded data.
 * With no source id, it drops every seeded source and the seeded dashboards.
 * With a source id, it drops only the rows that source owns.
 */
export async function startDevSeedRemoval(access: DataSourceAccess, user: PublicUser, sourceId?: string): Promise<DevSeedState> {
  if (isServerClosing()) throw new ServerClosingError();
  const selected = cleanSourceId(sourceId);
  const seed = await loadSeed();
  const current = await readDoc();
  if (selected) {
    const { sources } = await planSources(access);
    if (!current.owned.some((item) => item.sourceId === selected)) {
      assertSeedTarget(seed, sources, selected);
    }
  }
  const scope = ownedSeedTargets(current.owned, selected);
  const steps = pendingSteps(scope, "erase");
  const claimed = await claim("remove", user, { steps });
  if (!claimed?.runId) throw new DevSeedError(409, "busy", "A seed run is already in progress.");

  launch(claimed.runId, async (signal, update) => {
    const result = await executeRemoval({ user, seed, scope, selected, claimed, signal, update, retainOwnership: false, access });
    await update({
      status: result.failed.length ? "failed" : "succeeded",
      error: result.failed.length ? "Some targets could not be removed." : null,
      owned: result.owned,
      finishedAt: new Date().toISOString(),
    });
  });
  return getDevSeedState();
}

/**
 * Erases the recorded sample data for the chosen target, then seeds that target.
 * One job holds the lock for both phases. A second start waits until this job ends.
 */
export async function startDevSeedFresh(access: DataSourceAccess, user: PublicUser, planId: string, size: SeedSize, sourceId?: string): Promise<DevSeedState> {
  if (isServerClosing()) throw new ServerClosingError();
  const seed = await loadSeed();
  const { sources, configs } = await planSources(access);
  const selected = cleanSourceId(sourceId);
  assertSeedTarget(seed, sources, selected);
  const plan = seed.planSeed(sources, size, selected);
  if (plan.planId !== planId) {
    throw new DevSeedError(409, "plan_changed", "The data sources changed. Review the plan again.");
  }
  if (plan.assignments.length === 0) {
    throw new DevSeedError(400, "no_targets", NO_TARGETS);
  }
  const asOf = seed.defaultAsOf();
  const current = await readDoc();
  const scope = ownedSeedTargets(current.owned, selected);
  const steps = pendingSteps(scope, "erase");
  const claimed = await claim("fresh", user, { size, asOf: asOf.toISOString().slice(0, 10), steps, phase: "erasing" });
  if (!claimed?.runId) throw new DevSeedError(409, "busy", "A seed run is already in progress.");
  const runId = claimed.runId;

  launch(runId, async (signal, update) => {
    const erased = await executeRemoval({ user, seed, scope, selected, claimed, signal, update, retainOwnership: true, access });
    if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("Seed run stopped");
    if (erased.failed.length > 0) {
      await update({
        status: "failed",
        error: "Some targets could not be removed. Dash did not seed.",
        owned: erased.owned,
        finishedAt: new Date().toISOString(),
      });
      return;
    }
    const mid = await readDoc();
    if (mid.runId !== runId) throw new Error("Another seed run took over. This run stopped.");
    await update({ phase: "seeding", steps: [...mid.steps, ...pendingSteps(plan.assignments, "seed")] });
    await executeSeed({
      user, seed, plan, size, asOf, configs, signal, update,
      stepOffset: mid.steps.length,
      respectOtherOwners: Boolean(selected),
      keepDashboardsWhenIdle: true,
      startingOwned: erased.owned,
      workspaceId: mid.workspaceId,
      dashboardIds: mid.dashboardIds,
    });
  });
  return getDevSeedState();
}
