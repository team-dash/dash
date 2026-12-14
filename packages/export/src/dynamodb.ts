import { randomBytes } from "node:crypto";
import { DynamoDbError, dynamoCall, dynamoSession, type DynamoDbSession } from "@dash/adapter-dynamodb";
import {
  QueryValidationError,
  assertIdentifier,
  type DynamoDbConnectionConfig,
  type ExportProgress,
  type ExportResult,
  type ExportValueType,
} from "@dash/core";
import {
  asExportError,
  ExportConflictError,
  ExportConfirmationError,
  ExportFailedError,
  ExportSchemaError,
  isExportError,
  scrubMessage,
  throwIfAborted,
} from "./errors.ts";
import type { DatasetExporter, ExportOptions, ExportRequest } from "./job.ts";
import { targetLabel } from "./names.ts";
import {
  columnMismatch,
  prepareDataset,
  type DestinationColumn,
  type PreparedColumn,
  type PreparedDataset,
} from "./values.ts";

/**
 * DynamoDB export writes one table in the saved region.
 * Each row is one item. The key attribute is `dash_key`.
 * `dash_schema` stores the column types so append can check them.
 * Replace writes a new table, deletes the old table, and copies the items.
 * DynamoDB has no schema. A target name cannot include one.
 */

const KEY = "dash_key";
const SCHEMA = "dash_schema";

/** DynamoDB accepts at most 25 items in one BatchWriteItem call. */
const MAX_BATCH_ROWS = 25;

/** Stay under the adapter request limit of 1.5 MB. */
const MAX_BATCH_BYTES = 500_000;

/** One item must stay under the DynamoDB item limit of 400 KB. */
const MAX_ITEM_BYTES = 350_000;

const MIN_TABLE_LENGTH = 3;
const MAX_TABLE_LENGTH = 255;
const MAX_JSON_DEPTH = 32;

const TYPES = new Set<ExportValueType>([
  "string",
  "integer",
  "decimal",
  "boolean",
  "date",
  "timestamp",
  "json",
]);

const DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

type AttributeValue =
  | { S: string }
  | { N: string }
  | { BOOL: boolean }
  | { NULL: true }
  | { L: AttributeValue[] }
  | { M: Record<string, AttributeValue> };

interface WriteContext {
  session: DynamoDbSession;
  secrets: readonly string[];
  signal?: AbortSignal;
}

export function openDynamoDbExporter(config: DynamoDbConnectionConfig): DatasetExporter {
  const early = secretsOf(config);
  let session: DynamoDbSession;
  try {
    session = dynamoSession(config);
  } catch (cause) {
    throw mapCause(cause, early);
  }
  const secrets = uniqueSecrets([
    ...early,
    session.secretAccessKey,
    session.sessionToken ?? "",
    session.accessKeyId.length >= 8 ? session.accessKeyId : "",
  ]);
  return {
    kind: "dynamodb",
    exportDataset: (request, options) => exportDynamo(session, secrets, request, options ?? {}),
    close: async () => undefined,
  };
}

async function exportDynamo(
  session: DynamoDbSession,
  secrets: readonly string[],
  request: ExportRequest,
  options: ExportOptions,
): Promise<ExportResult> {
  const ctx: WriteContext = { session, secrets, ...(options.signal ? { signal: options.signal } : {}) };
  const prepared = prepareDataset(request.dataset);
  if (request.target.namespace) {
    throw new ExportSchemaError("DynamoDB has no schema. Remove the schema from the target name.");
  }
  const table = assertTable(request.target.name);
  for (const column of prepared.columns) {
    assertColumn(column.name);
  }
  const label = targetLabel({ name: table });
  const report = (phase: ExportProgress["phase"], rowsWritten: number, message: string) => {
    options.onProgress?.({ phase, rowsWritten, rowsTotal: prepared.rows.length, message });
  };
  throwIfAborted(options.signal);
  report("inspect", 0, "Dash checks the destination.");

  const exists = await tableExists(ctx, table);
  if (request.mode === "create" && exists) {
    throw new ExportConflictError("The table already exists. Choose append or replace.");
  }
  if (request.mode === "replace" && exists && !request.confirmReplace) {
    throw new ExportConfirmationError();
  }
  if (request.mode === "append" && exists) {
    const mismatch = await schemaMismatch(ctx, table, prepared);
    if (mismatch) {
      throw new ExportSchemaError(mismatch);
    }
  }

  const appending = request.mode === "append" && exists;
  const replacing = request.mode === "replace" && exists;
  const cap = batchRowCap(options.batchRows);
  const groups = rowGroups(prepared, cap);
  report(
    "prepare",
    0,
    appending ? "Dash appends the rows." : replacing ? "Dash replaces the table." : "Dash creates the table.",
  );

  if (!replacing) {
    let created = false;
    try {
      if (!exists) {
        await createReady(ctx, table);
        created = true;
      }
      const batches = await writeGroups(ctx, table, groups, prepared.rows.length, options, report);
      report("done", prepared.rows.length, `Dash wrote ${prepared.rows.length} rows.`);
      return done(label, request.mode, prepared.rows.length, batches, !appending, false);
    } catch (cause) {
      if (created) {
        await deleteQuiet(ctx, table);
      }
      throw mapCause(cause, secrets);
    }
  }

  const staging = stagingName();
  let stagingReady = false;
  let originalRemoved = false;
  try {
    await createReady(ctx, staging);
    stagingReady = true;
    const batches = await writeGroups(ctx, staging, groups, prepared.rows.length, options, report);
    await deleteAndWait(ctx, table);
    originalRemoved = true;
    await createReady(ctx, table);
    await copyTable(ctx, staging, table);
    await deleteQuiet(ctx, staging);
    report("done", prepared.rows.length, `Dash wrote ${prepared.rows.length} rows.`);
    return done(label, request.mode, prepared.rows.length, batches, true, true);
  } catch (cause) {
    if (stagingReady && !originalRemoved) {
      await deleteQuiet(ctx, staging);
    }
    if (originalRemoved) {
      throw new ExportFailedError(
        `Dash saved the new rows in ${staging}. The table ${table} was removed, and the copy failed.`,
      );
    }
    throw mapCause(cause, secrets);
  }
}

async function tableExists(ctx: WriteContext, table: string): Promise<boolean> {
  try {
    await callRaw(ctx, "DescribeTable", { TableName: table });
    return true;
  } catch (cause) {
    if (isType(cause, "ResourceNotFoundException")) {
      return false;
    }
    throw cause;
  }
}

async function schemaMismatch(
  ctx: WriteContext,
  table: string,
  prepared: PreparedDataset,
): Promise<string | null> {
  const page = await callRaw(ctx, "Scan", {
    TableName: table,
    Limit: 1,
    ConsistentRead: true,
  });
  const items = scanItems(page);
  if (items.length === 0) {
    return null;
  }
  const text = schemaText(items[0] ?? {});
  if (!text) {
    throw new ExportSchemaError("The destination has no Dash column schema.");
  }
  return columnMismatch(prepared.columns, parseSchema(text));
}

function rowGroups(
  prepared: PreparedDataset,
  maxRows: number,
): Record<string, AttributeValue>[][] {
  if (prepared.rows.length === 0) {
    return [];
  }
  const schema = schemaDocument(prepared.columns);
  const stamp = randomBytes(8).toString("hex");
  const items = prepared.rows.map((row, index) => itemOf(prepared.columns, row, rowKey(stamp, index), schema));
  return groupItems(items, maxRows);
}

async function writeGroups(
  ctx: WriteContext,
  table: string,
  groups: readonly (readonly Record<string, AttributeValue>[])[],
  total: number,
  options: ExportOptions,
  report: (phase: ExportProgress["phase"], rowsWritten: number, message: string) => void,
): Promise<number> {
  let written = 0;
  for (const group of groups) {
    throwIfAborted(options.signal);
    await putItems(ctx, table, group);
    written += group.length;
    report("write", written, `Dash wrote ${written} of ${total} rows.`);
  }
  return groups.length;
}

async function copyTable(ctx: WriteContext, from: string, to: string): Promise<void> {
  const items = await scanAll(ctx, from);
  const groups = groupItems(items, MAX_BATCH_ROWS);
  for (const group of groups) {
    throwIfAborted(ctx.signal);
    await putItems(ctx, to, group);
  }
}

async function scanAll(ctx: WriteContext, table: string): Promise<Record<string, AttributeValue>[]> {
  const items: Record<string, AttributeValue>[] = [];
  const seen = new Set<string>();
  let start: Record<string, unknown> | undefined;
  while (true) {
    const body: Record<string, unknown> = { TableName: table, ConsistentRead: true };
    if (start) {
      body.ExclusiveStartKey = start;
    }
    const page = await callRaw(ctx, "Scan", body);
    for (const item of scanItems(page)) {
      items.push(item as Record<string, AttributeValue>);
    }
    const next = lastKey(page);
    if (!next) {
      return items;
    }
    const mark = JSON.stringify(next);
    if (seen.has(mark)) {
      throw new ExportFailedError("DynamoDB repeated a page.");
    }
    seen.add(mark);
    start = next;
  }
}

async function putItems(
  ctx: WriteContext,
  table: string,
  items: readonly Record<string, AttributeValue>[],
): Promise<void> {
  let pending = items.map((item) => ({ PutRequest: { Item: item } }));
  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (pending.length === 0) {
      return;
    }
    const result = await callRaw(ctx, "BatchWriteItem", { RequestItems: { [table]: pending } });
    const left = unprocessed(result, table);
    if (left.length === 0) {
      return;
    }
    pending = left;
    if (attempt === 5) {
      throw new ExportFailedError("DynamoDB did not accept the items.");
    }
    await delay(50 * (attempt + 1), ctx.signal);
  }
}

async function createReady(ctx: WriteContext, table: string): Promise<void> {
  const body = {
    TableName: table,
    AttributeDefinitions: [{ AttributeName: KEY, AttributeType: "S" }],
    KeySchema: [{ AttributeName: KEY, KeyType: "HASH" }],
    BillingMode: "PAY_PER_REQUEST",
  };
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      await callRaw(ctx, "CreateTable", body);
      break;
    } catch (cause) {
      if (isType(cause, "ResourceInUseException") && attempt < 29) {
        await delay(200, ctx.signal);
        continue;
      }
      throw cause instanceof DynamoDbError ? mapCause(cause, ctx.secrets) : cause;
    }
  }
  await waitStatus(ctx, table, "ACTIVE", "The DynamoDB table was not ready.");
}

async function deleteAndWait(ctx: WriteContext, table: string): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      await callRaw(ctx, "DeleteTable", { TableName: table });
      break;
    } catch (cause) {
      if (isType(cause, "ResourceNotFoundException")) {
        return;
      }
      if (isType(cause, "ResourceInUseException") && attempt < 29) {
        await delay(200, ctx.signal);
        continue;
      }
      throw cause instanceof DynamoDbError ? mapCause(cause, ctx.secrets) : cause;
    }
  }
  await waitGone(ctx, table);
}

async function deleteQuiet(ctx: WriteContext, table: string): Promise<void> {
  const cleanup: WriteContext = { session: ctx.session, secrets: ctx.secrets };
  try {
    await deleteAndWait(cleanup, table);
  } catch {
    // A failed cleanup must not hide the original error.
  }
}

async function waitStatus(ctx: WriteContext, table: string, status: string, failure: string): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const body = await callRaw(ctx, "DescribeTable", { TableName: table });
    if (tableStatus(body) === status) {
      return;
    }
    await delay(200, ctx.signal);
  }
  throw new ExportFailedError(failure);
}

async function waitGone(ctx: WriteContext, table: string): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      await callRaw(ctx, "DescribeTable", { TableName: table });
    } catch (cause) {
      if (isType(cause, "ResourceNotFoundException")) {
        return;
      }
      throw cause;
    }
    await delay(200, ctx.signal);
  }
  throw new ExportFailedError("The DynamoDB table was not removed.");
}

async function callRaw(ctx: WriteContext, target: string, body: Record<string, unknown>): Promise<unknown> {
  throwIfAborted(ctx.signal);
  try {
    return await dynamoCall(ctx.session, target, body, ctx.signal ?? new AbortController().signal);
  } catch (cause) {
    if (
      cause instanceof DynamoDbError &&
      (cause.type === "ResourceNotFoundException" || cause.type === "ResourceInUseException")
    ) {
      throw cause;
    }
    throw mapCause(cause, ctx.secrets);
  }
}

function itemOf(
  columns: readonly PreparedColumn[],
  row: readonly unknown[],
  key: string,
  schema: string,
): Record<string, AttributeValue> {
  const item: Record<string, AttributeValue> = {
    [KEY]: { S: key },
    [SCHEMA]: { S: schema },
  };
  columns.forEach((column, index) => {
    item[column.name] = attributeFor(column, row[index]);
  });
  const size = Buffer.byteLength(JSON.stringify(item));
  if (size > MAX_ITEM_BYTES) {
    throw new ExportSchemaError("One row is too large for DynamoDB.");
  }
  return item;
}

function attributeFor(column: PreparedColumn, value: unknown): AttributeValue {
  if (value === null || value === undefined) {
    return { NULL: true };
  }
  switch (column.type) {
    case "string":
    case "date":
    case "timestamp":
      if (typeof value !== "string") {
        throw new ExportSchemaError(`Column ${column.name} is not text.`);
      }
      return { S: value };
    case "integer":
    case "decimal":
      if (typeof value !== "number" && typeof value !== "string") {
        throw new ExportSchemaError(`Column ${column.name} is not a number.`);
      }
      return { N: String(value) };
    case "boolean":
      if (typeof value !== "boolean") {
        throw new ExportSchemaError(`Column ${column.name} is not a boolean.`);
      }
      return { BOOL: value };
    case "json":
      return jsonAttribute(column.name, value, 0);
  }
}

function jsonAttribute(column: string, value: unknown, depth: number): AttributeValue {
  if (depth > MAX_JSON_DEPTH) {
    throw new ExportSchemaError(`Column ${column} is too deep.`);
  }
  if (value === null) {
    return { NULL: true };
  }
  if (typeof value === "boolean") {
    return { BOOL: value };
  }
  if (typeof value === "number") {
    return { N: jsonNumber(column, value) };
  }
  if (typeof value === "string") {
    return { S: value };
  }
  if (Array.isArray(value)) {
    return { L: value.map((entry) => jsonAttribute(column, entry, depth + 1)) };
  }
  if (typeof value === "object") {
    const map: Record<string, AttributeValue> = {};
    for (const key of Object.keys(value)) {
      map[key] = jsonAttribute(column, (value as Record<string, unknown>)[key], depth + 1);
    }
    return { M: map };
  }
  throw new ExportSchemaError(`Column ${column} is not JSON.`);
}

function jsonNumber(column: string, value: number): string {
  if (!Number.isFinite(value)) {
    throw new ExportSchemaError(`Column ${column} is not a finite number.`);
  }
  if (Object.is(value, -0)) {
    return "0";
  }
  const text = String(value);
  if (!DECIMAL.test(text)) {
    throw new ExportSchemaError(`Column ${column} is not a finite number.`);
  }
  return text;
}

function schemaDocument(columns: readonly PreparedColumn[]): string {
  return JSON.stringify(
    columns.map((column) => ({ name: column.name, type: column.type, nullable: column.nullable })),
  );
}

function parseSchema(text: string): DestinationColumn[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new ExportSchemaError("The destination schema is not valid.");
  }
  if (!Array.isArray(parsed)) {
    throw new ExportSchemaError("The destination schema is not valid.");
  }
  return parsed.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new ExportSchemaError("The destination schema is not valid.");
    }
    const record = entry as Record<string, unknown>;
    if (
      typeof record.name !== "string" ||
      typeof record.type !== "string" ||
      typeof record.nullable !== "boolean" ||
      !TYPES.has(record.type as ExportValueType)
    ) {
      throw new ExportSchemaError("The destination schema is not valid.");
    }
    return {
      name: record.name,
      type: record.type as ExportValueType,
      nullable: record.nullable,
    };
  });
}

function groupItems(
  items: readonly Record<string, AttributeValue>[],
  maxRows: number,
): Record<string, AttributeValue>[][] {
  const groups: Record<string, AttributeValue>[][] = [];
  let current: Record<string, AttributeValue>[] = [];
  let bytes = 0;
  const flush = () => {
    if (current.length === 0) {
      return;
    }
    groups.push(current);
    current = [];
    bytes = 0;
  };
  for (const item of items) {
    const size = Buffer.byteLength(JSON.stringify(item));
    if (current.length >= maxRows || (current.length > 0 && bytes + size > MAX_BATCH_BYTES)) {
      flush();
    }
    current.push(item);
    bytes += size;
  }
  flush();
  return groups;
}

function unprocessed(body: unknown, table: string): Array<{ PutRequest: { Item: Record<string, AttributeValue> } }> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return [];
  }
  const raw = (body as { UnprocessedItems?: unknown }).UnprocessedItems;
  if (raw === undefined) {
    return [];
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ExportFailedError("DynamoDB returned an unexpected response.");
  }
  const requests = (raw as Record<string, unknown>)[table];
  if (requests === undefined) {
    return [];
  }
  if (!Array.isArray(requests)) {
    throw new ExportFailedError("DynamoDB returned an unexpected response.");
  }
  return requests as Array<{ PutRequest: { Item: Record<string, AttributeValue> } }>;
}

function scanItems(body: unknown): Record<string, unknown>[] {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return [];
  }
  const items = (body as { Items?: unknown }).Items;
  if (items === undefined) {
    return [];
  }
  if (!Array.isArray(items)) {
    throw new ExportFailedError("DynamoDB returned an unexpected response.");
  }
  return items.filter(
    (item): item is Record<string, unknown> => !!item && typeof item === "object" && !Array.isArray(item),
  );
}

function lastKey(body: unknown): Record<string, unknown> | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return undefined;
  }
  const key = (body as { LastEvaluatedKey?: unknown }).LastEvaluatedKey;
  if (key === undefined) {
    return undefined;
  }
  if (!key || typeof key !== "object" || Array.isArray(key)) {
    throw new ExportFailedError("DynamoDB returned an unexpected response.");
  }
  return key as Record<string, unknown>;
}

function schemaText(item: Record<string, unknown>): string | undefined {
  const attr = item[SCHEMA];
  if (!attr || typeof attr !== "object" || Array.isArray(attr)) {
    return undefined;
  }
  const text = (attr as { S?: unknown }).S;
  return typeof text === "string" ? text : undefined;
}

function tableStatus(body: unknown): string {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return "";
  }
  const table = (body as { Table?: { TableStatus?: unknown } }).Table;
  return typeof table?.TableStatus === "string" ? table.TableStatus : "";
}

function assertTable(name: string): string {
  const safe = assertIdentifier(name, "table");
  if (safe.length < MIN_TABLE_LENGTH) {
    throw new ExportSchemaError("The table name is too short.");
  }
  if (safe.length > MAX_TABLE_LENGTH) {
    throw new ExportSchemaError("The table name is too long.");
  }
  return safe;
}

function assertColumn(name: string): void {
  const safe = assertIdentifier(name, "column");
  if (safe === KEY || safe === SCHEMA) {
    throw new ExportSchemaError(`The column name ${safe} is reserved.`);
  }
}

function rowKey(stamp: string, index: number): string {
  return `${stamp}${index.toString(16).padStart(6, "0")}`;
}

function stagingName(): string {
  return `z${randomBytes(4).toString("hex")}`;
}

function batchRowCap(value: number | undefined): number {
  if (value === undefined || !Number.isInteger(value) || value < 1) {
    return MAX_BATCH_ROWS;
  }
  return Math.min(value, MAX_BATCH_ROWS);
}

function isType(error: unknown, type: string): boolean {
  return error instanceof DynamoDbError && error.type === type;
}

function secretsOf(config: DynamoDbConnectionConfig): string[] {
  return uniqueSecrets([
    config.secretAccessKey ?? "",
    config.sessionToken ?? "",
    config.connectionString ?? "",
    (config.accessKeyId ?? "").length >= 8 ? (config.accessKeyId ?? "") : "",
  ]);
}

function uniqueSecrets(values: readonly string[]): string[] {
  const secrets = values.filter((value) => value.length >= 4);
  return [...new Set(secrets)].sort((left, right) => right.length - left.length);
}

function mapCause(cause: unknown, secrets: readonly string[]): Error {
  if (isExportError(cause) || cause instanceof QueryValidationError) {
    return cause;
  }
  if (cause instanceof DynamoDbError) {
    return new ExportFailedError(scrubMessage(cause.message, secrets));
  }
  return asExportError(cause, secrets);
}

function delay(ms: number, signal: AbortSignal | undefined): Promise<void> {
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      const reason = signal?.reason;
      reject(reason instanceof Error ? reason : new Error("Export stopped."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function done(
  target: string,
  mode: ExportRequest["mode"],
  rowsWritten: number,
  batches: number,
  created: boolean,
  replaced: boolean,
): ExportResult {
  return { provider: "dynamodb", mode, target, rowsWritten, batches, created, replaced };
}
