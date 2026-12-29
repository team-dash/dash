import { findUserById } from "../auth.ts";
import {
  inspectDataSourceLookup,
  sampleWorkspaceIdForSource,
  sourceWorkspaceIdForLookup,
  type DataSourceAccess,
} from "../services/data-sources.ts";
import { personalWorkspaceId } from "../services/workspaces.ts";

const SAFE_ID = /^[A-Za-z0-9:_-]{1,128}$/;
const SAFE_FIELD = /^[A-Za-z0-9 _-]{1,48}$/;

export interface DatasetSourceLookupRef {
  id: unknown;
  field: string;
}

/** Text for a stored id. The sanitizer keeps this text. */
export function storedLookupIdText(value: unknown): string {
  if (typeof value === "string") return SAFE_ID.test(value) ? value : "invalid";
  if (value && typeof value === "object" && "toHexString" in value) {
    const hex = (value as { toHexString?: unknown }).toHexString;
    if (typeof hex === "function") {
      const text = hex.call(value);
      return typeof text === "string" && SAFE_ID.test(text) ? `objectid ${text}` : "type object";
    }
  }
  if (value == null) return "none";
  return `type ${typeof value}`;
}

function storedLookupIdType(value: unknown): string {
  if (typeof value === "string") return "string";
  if (value && typeof value === "object" && "toHexString" in value) return "objectid";
  if (value == null) return "none";
  return typeof value;
}

function safeField(field: string): string {
  return SAFE_FIELD.test(field) ? field : "unknown";
}

async function ownerFound(createdBy: unknown): Promise<boolean> {
  if (typeof createdBy !== "string" || createdBy.trim() === "") return false;
  return Boolean(await findUserById(createdBy));
}

/** True when the refresh access can read this stored source id. */
export async function refreshSourceReadable(access: DataSourceAccess, id: unknown): Promise<boolean> {
  return (await inspectDataSourceLookup(access, id)) === "readable";
}

/** The stored source references that a refresh reads. */
export function datasetSourceLookupRefs(row: { sources?: unknown; spec?: unknown }): DatasetSourceLookupRef[] {
  const refs: DatasetSourceLookupRef[] = [];
  if (Array.isArray(row.sources)) {
    for (const source of row.sources) {
      const id = source && typeof source === "object" ? (source as { dataSourceId?: unknown }).dataSourceId : undefined;
      refs.push({ id, field: "sources dataSourceId" });
    }
  }
  const spec = row.spec;
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) return refs;
  const record = spec as { sources?: unknown; sourceA?: unknown; sourceB?: unknown };
  if (Array.isArray(record.sources)) {
    for (const source of record.sources) {
      const id = source && typeof source === "object" ? (source as { dataSourceId?: unknown }).dataSourceId : undefined;
      refs.push({ id, field: "spec sources dataSourceId" });
    }
    return refs;
  }
  const sourceA = record.sourceA && typeof record.sourceA === "object"
    ? (record.sourceA as { dataSourceId?: unknown }).dataSourceId
    : undefined;
  const sourceB = record.sourceB && typeof record.sourceB === "object"
    ? (record.sourceB as { dataSourceId?: unknown }).dataSourceId
    : undefined;
  refs.push({ id: sourceA, field: "spec sourceA dataSourceId" });
  refs.push({ id: sourceB, field: "spec sourceB dataSourceId" });
  return refs;
}

/**
 * A safe lookup miss message.
 * The text names the source id, the reference field, the owner result, and the scopes.
 * The text has no credential, host, or connection string.
 */
export async function refreshSourceLookupDetail(input: {
  access: DataSourceAccess;
  createdBy: unknown;
  sourceId: unknown;
  field: string;
}): Promise<string> {
  const owner = (await ownerFound(input.createdBy)) ? "yes" : "no";
  const personal = input.access.ownerUserId ? personalWorkspaceId(input.access.ownerUserId) : "none";
  const unowned = input.access.includeUnowned === true || input.access.ownerIsAdmin === true ? "yes" : "no";
  const sample = (await sampleWorkspaceIdForSource(input.sourceId)) ?? "none";
  const sourceWorkspace = (await sourceWorkspaceIdForLookup(input.sourceId)) ?? "none";
  const document = await inspectDataSourceLookup(input.access, input.sourceId);
  return [
    "Data source not found",
    `id ${storedLookupIdText(input.sourceId)}`,
    `type ${storedLookupIdType(input.sourceId)}`,
    `field ${safeField(input.field)}`,
    `owner found ${owner}`,
    `document ${document === "readable" ? "unread" : document}`,
    `scopes dataset ${storedLookupIdText(input.access.workspaceId)}`,
    `personal ${storedLookupIdText(personal)}`,
    `unowned ${unowned}`,
    `sample ${storedLookupIdText(sample)}`,
    `source ${storedLookupIdText(sourceWorkspace)}`,
  ].join(" ");
}

/** The first stored source reference that this access cannot read. */
export async function firstUnreadableDatasetSource(
  access: DataSourceAccess,
  row: { sources?: unknown; spec?: unknown },
): Promise<DatasetSourceLookupRef | null> {
  for (const ref of datasetSourceLookupRefs(row)) {
    if (!(await refreshSourceReadable(access, ref.id))) return ref;
  }
  return null;
}
