import { nowIso, refreshControls, type RefreshControlDoc } from "./db.ts";

/**
 * Refresh stays off until a deployment operator turns a switch on.
 * A check does not read source data, and it does not publish a result.
 * A notification does not grant read, query, publication, or sharing rights.
 */

export const REFRESH_CONTROL_ID = "global" as const;
export const REFRESH_DISABLED = "refresh_disabled" as const;
export const REFRESH_PAUSED = "refresh_paused" as const;

const DISABLED_FLAG = "DASH_REFRESH_DISABLED";
const OPERATOR_FLAG = "DASH_REFRESH_OPERATOR_IDS";
const MAX_REASON = 500;
const MAX_DATASET_IDS = 1_000;
const ID_TEXT = /^[A-Za-z0-9_.:@-]{1,128}$/;
const SWITCH_KEYS = [
  "webhookIntake",
  "scheduling",
  "admission",
  "claims",
  "publication",
  "cancelActive",
] as const;

type SwitchName = (typeof SWITCH_KEYS)[number];
type AllowSwitch = Exclude<SwitchName, "cancelActive">;

export type RefreshSwitches = Record<SwitchName, boolean>;

export type RefreshDecision = { ok: true } | { ok: false; code: typeof REFRESH_DISABLED | typeof REFRESH_PAUSED };

export interface DeploymentOperator {
  kind: "deployment-operator";
  userId: string;
}

export interface SessionPrincipal {
  kind: "session";
  userId: string;
  orgRole: "admin" | "member";
}

export interface WorkspacePrincipal {
  kind: "workspace";
  userId: string;
  workspaceRole: "owner" | "editor" | "viewer";
}

export interface McpPrincipal {
  kind: "mcp";
  userId: string;
  scopes: readonly string[];
}

export type RefreshActor = DeploymentOperator | SessionPrincipal | WorkspacePrincipal | McpPrincipal;

export interface RefreshControlWrite {
  expectedRevision: number;
  switches: RefreshSwitches;
  disabledDatasetIds: readonly string[];
  reason: string;
}

export type RefreshControlView =
  | { state: "ready"; control: RefreshControlDoc }
  | { state: "missing" }
  | { state: "malformed" }
  | { state: "unreadable" };

export class RefreshControlError extends Error {
  readonly code: "refresh_control_forbidden" | "refresh_control_conflict" | "refresh_control_invalid";

  constructor(
    code: "refresh_control_forbidden" | "refresh_control_conflict" | "refresh_control_invalid",
    message: string,
  ) {
    super(message);
    this.name = "RefreshControlError";
    this.code = code;
  }
}

const CLOSED_SWITCHES: RefreshSwitches = {
  webhookIntake: false,
  scheduling: false,
  admission: false,
  claims: false,
  publication: false,
  cancelActive: false,
};

function readEnv(name: string): string | undefined {
  const env = process.env;
  if (env == null || typeof env !== "object") {
    throw new Error("The process environment is unreadable.");
  }
  const value = env[name];
  if (value !== undefined && typeof value !== "string") {
    throw new Error("The environment value is unreadable.");
  }
  return value;
}

/** True when the deployment flag blocks refresh. A missing or bad read blocks refresh. */
export function deploymentRefreshDisabled(): boolean {
  const raw = readEnv(DISABLED_FLAG);
  if (raw === undefined) return true;
  const value = raw.trim();
  return value !== "0" && value !== "false";
}

function operatorIds(): ReadonlySet<string> {
  const raw = readEnv(OPERATOR_FLAG);
  if (raw === undefined || raw.trim() === "") return new Set();
  return new Set(
    raw
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0),
  );
}

function assertOperator(actor: RefreshActor): void {
  let ids: ReadonlySet<string>;
  try {
    ids = operatorIds();
  } catch {
    throw forbidden();
  }
  if (actor.kind !== "deployment-operator" || !ids.has(actor.userId)) {
    throw forbidden();
  }
}

function forbidden(): RefreshControlError {
  return new RefreshControlError(
    "refresh_control_forbidden",
    "Only a deployment operator can change refresh controls.",
  );
}

function conflict(): RefreshControlError {
  return new RefreshControlError("refresh_control_conflict", "The refresh control revision does not match.");
}

function invalid(message: string): RefreshControlError {
  return new RefreshControlError("refresh_control_invalid", message);
}

function parseSwitches(value: unknown): RefreshSwitches | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  const keys = Object.keys(row);
  if (keys.length !== SWITCH_KEYS.length) return undefined;
  const switches = {} as RefreshSwitches;
  for (const key of SWITCH_KEYS) {
    if (typeof row[key] !== "boolean") return undefined;
    switches[key] = row[key];
  }
  return switches;
}

function parseDatasetIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_DATASET_IDS) return undefined;
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !ID_TEXT.test(item) || ids.includes(item)) return undefined;
    ids.push(item);
  }
  return ids;
}

function parseStoredControl(value: unknown): RefreshControlDoc | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (row._id !== REFRESH_CONTROL_ID) return undefined;
  if (typeof row.revision !== "number" || !Number.isInteger(row.revision) || row.revision < 1) return undefined;
  const switches = parseSwitches(row.switches);
  const disabledDatasetIds = parseDatasetIds(row.disabledDatasetIds);
  if (!switches || !disabledDatasetIds) return undefined;
  if (typeof row.actorId !== "string" || !ID_TEXT.test(row.actorId)) return undefined;
  if (typeof row.reason !== "string" || row.reason.length === 0 || row.reason.length > MAX_REASON) return undefined;
  if (row.reason !== row.reason.trim()) return undefined;
  if (typeof row.changedAt !== "string" || !Number.isFinite(Date.parse(row.changedAt))) return undefined;
  return {
    _id: REFRESH_CONTROL_ID,
    revision: row.revision,
    switches,
    disabledDatasetIds,
    actorId: row.actorId,
    reason: row.reason,
    changedAt: row.changedAt,
  };
}

function validateWrite(write: RefreshControlWrite): { switches: RefreshSwitches; disabledDatasetIds: string[]; reason: string } {
  if (!Number.isInteger(write.expectedRevision) || write.expectedRevision < 0) {
    throw invalid("The expected revision is not valid.");
  }
  const switches = parseSwitches(write.switches);
  if (!switches) throw invalid("The refresh switches are not valid.");
  const disabledDatasetIds = parseDatasetIds(write.disabledDatasetIds);
  if (!disabledDatasetIds) throw invalid("The dataset list is not valid.");
  if (typeof write.reason !== "string") throw invalid("The reason is not text.");
  const reason = write.reason.trim();
  if (reason.length === 0 || reason.length > MAX_REASON) throw invalid("The reason is empty or too long.");
  return { switches, disabledDatasetIds, reason };
}

type Loaded = { deploymentDisabled: boolean; view: RefreshControlView };

async function loadState(): Promise<Loaded> {
  let deploymentDisabled = true;
  try {
    deploymentDisabled = deploymentRefreshDisabled();
  } catch {
    deploymentDisabled = true;
  }
  try {
    const row = await (await refreshControls()).findOne({ _id: REFRESH_CONTROL_ID });
    if (!row) return { deploymentDisabled, view: { state: "missing" } };
    const control = parseStoredControl(row);
    if (!control) return { deploymentDisabled, view: { state: "malformed" } };
    return { deploymentDisabled, view: { state: "ready", control } };
  } catch {
    return { deploymentDisabled, view: { state: "unreadable" } };
  }
}

function decideAllow(loaded: Loaded, name: AllowSwitch, datasetId?: string): RefreshDecision {
  if (loaded.deploymentDisabled || loaded.view.state !== "ready") {
    return { ok: false, code: REFRESH_DISABLED };
  }
  if (datasetId !== undefined && loaded.view.control.disabledDatasetIds.includes(datasetId)) {
    return { ok: false, code: REFRESH_DISABLED };
  }
  if (!loaded.view.control.switches[name]) return { ok: false, code: REFRESH_PAUSED };
  return { ok: true };
}

function decideCancel(loaded: Loaded): boolean {
  if (loaded.deploymentDisabled || loaded.view.state !== "ready") return true;
  return loaded.view.control.switches.cancelActive;
}

async function allow(name: AllowSwitch, datasetId?: string): Promise<RefreshDecision> {
  return decideAllow(await loadState(), name, datasetId);
}

export async function canAcceptWebhook(datasetId?: string): Promise<RefreshDecision> {
  return allow("webhookIntake", datasetId);
}

export async function canSchedule(datasetId?: string): Promise<RefreshDecision> {
  return allow("scheduling", datasetId);
}

export async function canAdmit(datasetId?: string): Promise<RefreshDecision> {
  return allow("admission", datasetId);
}

export async function canClaim(datasetId?: string): Promise<RefreshDecision> {
  return allow("claims", datasetId);
}

export async function canPublish(datasetId?: string): Promise<RefreshDecision> {
  return allow("publication", datasetId);
}

/** True when an active attempt is not valid. */
export async function isCancelActive(): Promise<boolean> {
  return decideCancel(await loadState());
}

export async function readRefreshControl(actor: RefreshActor): Promise<RefreshControlView> {
  assertOperator(actor);
  try {
    return (await loadState()).view;
  } catch {
    return { state: "unreadable" };
  }
}

function duplicateKey(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code: unknown }).code === 11000;
}

export async function updateRefreshControl(actor: RefreshActor, write: RefreshControlWrite): Promise<RefreshControlDoc> {
  assertOperator(actor);
  const next = validateWrite(write);
  const collection = await refreshControls();
  const changedAt = nowIso();
  const doc: RefreshControlDoc = {
    _id: REFRESH_CONTROL_ID,
    revision: write.expectedRevision === 0 ? 1 : write.expectedRevision + 1,
    switches: next.switches,
    disabledDatasetIds: next.disabledDatasetIds,
    actorId: actor.userId,
    reason: next.reason,
    changedAt,
  };
  if (write.expectedRevision === 0) {
    try {
      await collection.insertOne(doc);
    } catch (error) {
      if (duplicateKey(error)) throw conflict();
      throw error;
    }
    return doc;
  }
  const updated = await collection.findOneAndUpdate(
    { _id: REFRESH_CONTROL_ID, revision: write.expectedRevision },
    {
      $set: {
        revision: doc.revision,
        switches: doc.switches,
        disabledDatasetIds: doc.disabledDatasetIds,
        actorId: doc.actorId,
        reason: doc.reason,
        changedAt: doc.changedAt,
      },
    },
    { returnDocument: "after" },
  );
  const parsed = updated ? parseStoredControl(updated) : undefined;
  if (!parsed) throw conflict();
  return parsed;
}

async function storedForRevision(actor: RefreshActor, expectedRevision: number): Promise<RefreshControlDoc | undefined> {
  assertOperator(actor);
  let row: unknown;
  try {
    row = await (await refreshControls()).findOne({ _id: REFRESH_CONTROL_ID });
  } catch {
    throw invalid("The refresh control document is not valid.");
  }
  if (!row) {
    if (expectedRevision !== 0) throw conflict();
    return undefined;
  }
  const parsed = parseStoredControl(row);
  if (!parsed) throw invalid("The refresh control document is not valid.");
  if (parsed.revision !== expectedRevision) throw conflict();
  return parsed;
}

/**
 * Stop new intake, schedules, admission, and claims.
 * Leave publication and cancel as they are, so active work can finish.
 */
export async function pauseNewWork(
  actor: RefreshActor,
  input: { expectedRevision: number; reason: string },
): Promise<RefreshControlDoc> {
  const current = await storedForRevision(actor, input.expectedRevision);
  const switches: RefreshSwitches = current
    ? { ...current.switches, webhookIntake: false, scheduling: false, admission: false, claims: false }
    : { ...CLOSED_SWITCHES };
  return updateRefreshControl(actor, {
    expectedRevision: input.expectedRevision,
    switches,
    disabledDatasetIds: current?.disabledDatasetIds ?? [],
    reason: input.reason,
  });
}

/** Turn every work switch off and mark active attempts invalid. */
export async function emergencyStop(
  actor: RefreshActor,
  input: { expectedRevision: number; reason: string },
): Promise<RefreshControlDoc> {
  const current = await storedForRevision(actor, input.expectedRevision);
  return updateRefreshControl(actor, {
    expectedRevision: input.expectedRevision,
    switches: { ...CLOSED_SWITCHES, cancelActive: true },
    disabledDatasetIds: current?.disabledDatasetIds ?? [],
    reason: input.reason,
  });
}
