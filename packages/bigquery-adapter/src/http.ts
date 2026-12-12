import { createSign, randomBytes } from "node:crypto";
import { isInternalQueryHost } from "@dash/core";
import { readFileSync } from "node:fs";
import type { BigQueryParam, BigQueryParamType } from "./sql.ts";

export interface BigQueryField {
  name: string;
  type: string;
  mode?: string;
}

export interface BigQueryQueryResult {
  rows: Record<string, unknown>[];
  fields: BigQueryField[];
}

export interface BigQueryTableField {
  name: string;
  type: string;
  mode?: "NULLABLE" | "REQUIRED";
  description?: string;
}

export interface BigQueryTableInput {
  schema: BigQueryTableField[];
  description?: string;
}

/** A BigQuery API response with a status other than 2xx. */
export class BigQueryHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "BigQueryHttpError";
    this.status = status;
  }
}

/**
 * A local emulator did not accept a load-job upload. The caller can use
 * streaming inserts instead. Google endpoints never raise this error.
 */
export class BigQueryUploadUnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BigQueryUploadUnsupportedError";
  }
}

export interface BigQueryClient {
  query(text: string, params?: BigQueryParam[], timeoutMs?: number): Promise<BigQueryQueryResult>;
  listDatasets(): Promise<string[]>;
  end(): Promise<void>;
}

/**
 * Dataset and table management on top of the read client. Only the
 * development seed writer uses these methods. The adapter does not.
 */
export interface BigQueryAdminClient extends BigQueryClient {
  getDataset(datasetId: string): Promise<{ description: string | null } | null>;
  createDataset(datasetId: string, options?: { description?: string }): Promise<void>;
  deleteDataset(datasetId: string): Promise<void>;
  getTable(datasetId: string, tableId: string): Promise<{ description: string | null } | null>;
  listTables(datasetId: string): Promise<string[]>;
  createTable(datasetId: string, tableId: string, input: BigQueryTableInput): Promise<void>;
  deleteTable(datasetId: string, tableId: string): Promise<void>;
  insertRows(datasetId: string, tableId: string, rows: Record<string, unknown>[], insertIdPrefix: string): Promise<void>;
  loadRows(
    datasetId: string,
    tableId: string,
    input: BigQueryTableInput & { rows: Record<string, unknown>[] },
    timeoutMs?: number,
  ): Promise<void>;
}

export interface BigQueryClientConfig {
  projectId: string;
  dataset?: string;
  location?: string;
  apiEndpoint?: string;
  credentials?: {
    client_email: string;
    private_key: string;
  };
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
  readFile?: (path: string) => string;
}

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const BQ_SCOPE = "https://www.googleapis.com/auth/bigquery";
const METADATA_TOKEN_URL =
  "http://169.254.169.254/computeMetadata/v1/instance/service-accounts/default/token";
const DEFAULT_ORIGIN = "https://bigquery.googleapis.com";
const MAX_DATASETS = 100;

interface SchemaField {
  name?: string;
  type?: string;
  mode?: string;
  fields?: SchemaField[];
}

interface QueryRow {
  f?: Array<{ v?: unknown }>;
}

interface QueryResponse {
  jobComplete?: boolean;
  jobReference?: { jobId?: string; location?: string };
  pageToken?: string;
  schema?: { fields?: SchemaField[] };
  rows?: QueryRow[];
  totalRows?: string;
  error?: { message?: string };
  datasets?: Array<{ datasetReference?: { datasetId?: string } }>;
  nextPageToken?: string;
}

export function bigQueryEndpoint(value: string | undefined): URL {
  const raw = value?.trim() || DEFAULT_ORIGIN;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("BigQuery API endpoint is invalid");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("BigQuery API endpoint must use http or https");
  }
  if (url.username || url.password) {
    throw new Error("BigQuery API endpoint must not include credentials");
  }
  if (url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    throw new Error("BigQuery API endpoint must be an origin without a path, query, or hash");
  }
  url.pathname = "/";
  url.search = "";
  url.hash = "";
  if (isGoogleApiHost(url) && url.protocol !== "https:") {
    throw new Error("BigQuery Google endpoints must use https");
  }
  if (isInternalQueryHost(url.hostname)) {
    throw new Error("BigQuery API endpoint cannot use a private or link-local address");
  }
  return url;
}

export function isGoogleApiHost(url: URL): boolean {
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  return host === "bigquery.googleapis.com" || host.endsWith(".googleapis.com");
}

function base64url(value: string | Buffer): string {
  const buffer = typeof value === "string" ? Buffer.from(value) : value;
  return buffer.toString("base64url");
}

export function normalizePrivateKey(privateKey: string): string {
  const trimmed = privateKey.trim();
  if (trimmed.includes("\\n") && !trimmed.includes("\n")) {
    return trimmed.replaceAll("\\n", "\n");
  }
  return trimmed;
}

export function signServiceAccountJwt(
  email: string,
  privateKey: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      iss: email,
      scope: BQ_SCOPE,
      aud: TOKEN_URL,
      iat: nowSeconds,
      exp: nowSeconds + 3600,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(normalizePrivateKey(privateKey)).toString("base64url");
  return `${signingInput}.${signature}`;
}

function parameterValue(type: BigQueryParamType, value: string | number | boolean): { value: string } {
  if (type === "BOOL") {
    return { value: value ? "true" : "false" };
  }
  return { value: String(value) };
}

function decodeScalar(type: string, raw: unknown): unknown {
  if (raw === null || raw === undefined) {
    return null;
  }
  const text = String(raw);
  switch (type) {
    case "INTEGER":
    case "INT64": {
      const parsed = Number(text);
      return Number.isSafeInteger(parsed) ? parsed : text;
    }
    case "FLOAT":
    case "FLOAT64": {
      const parsed = Number(text);
      return Number.isFinite(parsed) ? parsed : text;
    }
    case "NUMERIC":
    case "BIGNUMERIC": {
      const parsed = Number(text);
      return Number.isFinite(parsed) && String(parsed) === text ? parsed : text;
    }
    case "TIMESTAMP": {
      const seconds = Number(text);
      if (!Number.isFinite(seconds)) {
        return text;
      }
      return new Date(seconds * 1000).toISOString();
    }
    case "BOOLEAN":
    case "BOOL":
      return text === "true";
    default:
      return text;
  }
}

const SQL_TYPE: Record<string, string> = {
  INTEGER: "INT64",
  FLOAT: "FLOAT64",
  BOOLEAN: "BOOL",
  RECORD: "STRUCT",
};

function sqlType(type: string): string {
  return SQL_TYPE[type] ?? type;
}

function decodeValue(field: SchemaField, raw: unknown): unknown {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (field.mode === "REPEATED") {
    const values = Array.isArray(raw) ? raw : [];
    return values.map((entry) => {
      const cell = entry && typeof entry === "object" && "v" in entry ? entry.v : entry;
      return decodeValue({ ...field, mode: "NULLABLE" }, cell);
    });
  }
  if ((field.type === "RECORD" || field.type === "STRUCT") && raw && typeof raw === "object" && "f" in raw) {
    const record = raw as QueryRow;
    const out: Record<string, unknown> = {};
    (field.fields ?? []).forEach((child, index) => {
      if (!child.name) {
        return;
      }
      out[child.name] = decodeValue(child, record.f?.[index]?.v);
    });
    return out;
  }
  return decodeScalar(field.type ?? "STRING", raw);
}

function rowsFromResponse(fields: SchemaField[], rows: QueryRow[] | undefined): Record<string, unknown>[] {
  return (rows ?? []).map((row) => {
    const record: Record<string, unknown> = {};
    fields.forEach((field, index) => {
      if (!field.name) {
        return;
      }
      record[field.name] = decodeValue(field, row.f?.[index]?.v);
    });
    return record;
  });
}

function apiMessage(payload: QueryResponse, status: number): string {
  if (payload.error?.message) {
    return `BigQuery API: ${payload.error.message}`;
  }
  return `BigQuery request failed (${status})`;
}

const CREDENTIALS_REQUIRED =
  "BigQuery credentials are required: provide a service account key, GOOGLE_APPLICATION_CREDENTIALS, or run on GCE";

export function createBigQueryClient(config: BigQueryClientConfig): BigQueryAdminClient {
  const origin = bigQueryEndpoint(config.apiEndpoint);
  const googleApi = isGoogleApiHost(origin);
  const fetchImpl = config.fetchImpl ?? fetch;
  const env = config.env ?? process.env;
  const readFile = config.readFile ?? ((path: string) => readFileSync(path, "utf8"));
  let closed = false;
  let cachedToken: { value: string; expiresAt: number } | undefined;
  let pendingToken: Promise<string> | undefined;

  function assertOpen(): void {
    if (closed) {
      throw new Error("BigQuery connection is closed");
    }
  }

  function credentials(): { client_email: string; private_key: string } | undefined {
    if (config.credentials?.client_email && config.credentials.private_key) {
      return config.credentials;
    }
    const path = env.GOOGLE_APPLICATION_CREDENTIALS;
    if (!path) {
      return undefined;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFile(path));
    } catch {
      throw new Error("GOOGLE_APPLICATION_CREDENTIALS is not a readable service account JSON key");
    }
    if (!parsed || typeof parsed !== "object") {
      throw new Error("GOOGLE_APPLICATION_CREDENTIALS is not a service account JSON key");
    }
    const record = parsed as { type?: string; client_email?: string; private_key?: string };
    if (record.type && record.type !== "service_account") {
      throw new Error("GOOGLE_APPLICATION_CREDENTIALS must be a service account key");
    }
    if (!record.client_email || !record.private_key) {
      throw new Error("GOOGLE_APPLICATION_CREDENTIALS is missing client_email or private_key");
    }
    return { client_email: record.client_email, private_key: record.private_key };
  }

  async function mintAccessToken(timeoutMs: number): Promise<string> {
    const key = credentials();
    if (key) {
      const assertion = signServiceAccountJwt(key.client_email, key.private_key);
      const response = await fetchImpl(TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion,
        }),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      let payload: { access_token?: string; expires_in?: number; error_description?: string };
      try {
        payload = (await response.json()) as typeof payload;
      } catch {
        throw new Error("BigQuery service account token request failed");
      }
      if (!response.ok || !payload.access_token) {
        throw new Error(payload.error_description || "BigQuery service account token request failed");
      }
      cachedToken = {
        value: payload.access_token,
        expiresAt: Date.now() + (payload.expires_in ?? 3600) * 1000,
      };
      return payload.access_token;
    }

    try {
      const response = await fetchImpl(METADATA_TOKEN_URL, {
        headers: { "Metadata-Flavor": "Google" },
        redirect: "error",
        signal: AbortSignal.timeout(Math.min(timeoutMs, 1_000)),
      });
      const payload = (await response.json()) as { access_token?: string; expires_in?: number };
      if (!response.ok || !payload.access_token) {
        throw new Error(CREDENTIALS_REQUIRED);
      }
      cachedToken = {
        value: payload.access_token,
        expiresAt: Date.now() + (payload.expires_in ?? 3600) * 1000,
      };
      return payload.access_token;
    } catch (error) {
      if (error instanceof Error && error.message === CREDENTIALS_REQUIRED) {
        throw error;
      }
      throw new Error(CREDENTIALS_REQUIRED);
    }
  }

  function fetchAccessToken(timeoutMs: number): Promise<string> {
    if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) {
      return Promise.resolve(cachedToken.value);
    }
    if (!pendingToken) {
      pendingToken = mintAccessToken(timeoutMs).finally(() => {
        pendingToken = undefined;
      });
    }
    return pendingToken;
  }

  async function authorization(timeoutMs: number): Promise<string | undefined> {
    if (!googleApi) {
      return undefined;
    }
    return fetchAccessToken(timeoutMs);
  }

  async function requestJson(url: URL, init: RequestInit, timeoutMs: number): Promise<QueryResponse> {
    assertOpen();
    const headers = new Headers(init.headers);
    headers.set("Accept", "application/json");
    const token = await authorization(timeoutMs);
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    let response: Response;
    try {
      response = await fetchImpl(url, {
        ...init,
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new Error(`BigQuery request timed out after ${timeoutMs} ms`);
      }
      throw error;
    }
    let payload: QueryResponse;
    try {
      payload = (await response.json()) as QueryResponse;
    } catch {
      throw new Error(`BigQuery request failed (${response.status})`);
    }
    if (!response.ok || payload.error) {
      throw new Error(apiMessage(payload, response.status));
    }
    return payload;
  }

  function transportDropped(error: unknown): boolean {
    if (!(error instanceof Error)) return false;
    if (error.name === "TimeoutError") return true;
    const cause = error.cause;
    const code =
      cause && typeof cause === "object" && "code" in cause ? String((cause as { code: unknown }).code) : "";
    return error.name === "TypeError" && (error.message === "fetch failed" || code === "UND_ERR_SOCKET");
  }

  async function send(
    url: URL,
    init: RequestInit,
    timeoutMs: number,
    allowNotFound = false,
    attempt = 0,
  ): Promise<{ status: number; payload: Record<string, unknown> | null }> {
    assertOpen();
    const headers = new Headers(init.headers);
    headers.set("Accept", "application/json");
    const token = await authorization(timeoutMs);
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    let response: Response;
    try {
      response = await fetchImpl(url, {
        ...init,
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      // A DELETE can lose the response when the emulator closes the socket.
      // One more attempt is safe because a missing table is success.
      if (attempt === 0 && allowNotFound && init.method === "DELETE" && transportDropped(error)) {
        return send(url, init, timeoutMs, allowNotFound, 1);
      }
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new Error(`BigQuery request timed out after ${timeoutMs} ms`);
      }
      throw error;
    }
    const text = await response.text();
    let payload: Record<string, unknown> | null = null;
    if (text) {
      try {
        payload = JSON.parse(text) as Record<string, unknown>;
      } catch {
        payload = null;
      }
    }
    if (allowNotFound && response.status === 404) {
      return { status: 404, payload };
    }
    if (!response.ok) {
      const message = (payload?.error as { message?: string } | undefined)?.message;
      throw new BigQueryHttpError(
        response.status,
        message ? `BigQuery API: ${message}` : `BigQuery request failed (${response.status})`,
      );
    }
    return { status: response.status, payload };
  }

  const projectPath = `/bigquery/v2/projects/${encodeURIComponent(config.projectId)}`;
  const datasetPath = (datasetId: string) => `${projectPath}/datasets/${encodeURIComponent(datasetId)}`;
  const tablePath = (datasetId: string, tableId: string) =>
    `${datasetPath(datasetId)}/tables/${encodeURIComponent(tableId)}`;
  const jsonInit = (method: string, body: unknown): RequestInit => ({
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const description = (payload: Record<string, unknown> | null) =>
    typeof payload?.description === "string" ? payload.description : null;

  function remaining(deadline: number): number {
    const left = deadline - Date.now();
    if (left <= 0) {
      throw new Error("BigQuery query did not finish within the time limit");
    }
    return left;
  }

  async function collectRows(initial: QueryResponse, deadline: number): Promise<BigQueryQueryResult> {
    let current = initial;
    for (let attempt = 0; attempt < 30 && current.jobComplete === false; attempt += 1) {
      const jobId = current.jobReference?.jobId;
      if (!jobId) {
        throw new Error("BigQuery query did not return a job id");
      }
      const url = new URL(
        `/bigquery/v2/projects/${encodeURIComponent(config.projectId)}/queries/${encodeURIComponent(jobId)}`,
        origin,
      );
      const waitMs = Math.min(remaining(deadline), 10_000);
      url.searchParams.set("timeoutMs", String(waitMs));
      url.searchParams.set("maxResults", "10000");
      const location = current.jobReference?.location ?? config.location;
      if (location) {
        url.searchParams.set("location", location);
      }
      current = await requestJson(url, { method: "GET" }, waitMs);
    }
    if (current.jobComplete === false) {
      throw new Error("BigQuery query did not finish within the time limit");
    }

    const fields = current.schema?.fields ?? [];
    const rows = [...(current.rows ?? [])];
    let pageToken = current.pageToken;
    const jobId = current.jobReference?.jobId;
    for (let page = 0; pageToken && jobId && page < 20; page += 1) {
      const url = new URL(
        `/bigquery/v2/projects/${encodeURIComponent(config.projectId)}/queries/${encodeURIComponent(jobId)}`,
        origin,
      );
      url.searchParams.set("pageToken", pageToken);
      url.searchParams.set("maxResults", "10000");
      const location = current.jobReference?.location ?? config.location;
      if (location) {
        url.searchParams.set("location", location);
      }
      const next = await requestJson(url, { method: "GET" }, remaining(deadline));
      rows.push(...(next.rows ?? []));
      pageToken = next.pageToken;
      current = next;
    }

    const namedFields: BigQueryField[] = fields
      .filter((field): field is SchemaField & { name: string; type: string } =>
        typeof field.name === "string" && typeof field.type === "string",
      )
      .map((field) => ({
        name: field.name,
        type: sqlType(field.type),
        ...(field.mode ? { mode: field.mode } : {}),
      }));
    return {
      fields: namedFields,
      rows: rowsFromResponse(fields, rows),
    };
  }

  return {
    async query(text, params = [], timeoutMs = 30_000) {
      const url = new URL(
        `/bigquery/v2/projects/${encodeURIComponent(config.projectId)}/queries`,
        origin,
      );
      const deadline = Date.now() + timeoutMs;
      const serverWait = Math.min(10_000, Math.max(1_000, timeoutMs - 2_000));
      const body: Record<string, unknown> = {
        query: text,
        useLegacySql: false,
        timeoutMs: serverWait,
        maxResults: 10_000,
      };
      if (config.location) {
        body.location = config.location;
      }
      if (config.dataset) {
        body.defaultDataset = { projectId: config.projectId, datasetId: config.dataset };
      }
      if (params.length > 0) {
        body.parameterMode = "NAMED";
        body.queryParameters = params.map((param) => ({
          name: param.name,
          parameterType: { type: param.type },
          parameterValue: parameterValue(param.type, param.value),
        }));
      }
      const payload = await requestJson(
        url,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
        remaining(deadline),
      );
      return collectRows(payload, deadline);
    },
    async listDatasets() {
      const ids: string[] = [];
      let pageToken: string | undefined;
      do {
        const url = new URL(
          `/bigquery/v2/projects/${encodeURIComponent(config.projectId)}/datasets`,
          origin,
        );
        url.searchParams.set("maxResults", String(MAX_DATASETS));
        if (pageToken) {
          url.searchParams.set("pageToken", pageToken);
        }
        const payload = await requestJson(url, { method: "GET" }, 10_000);
        for (const dataset of payload.datasets ?? []) {
          const id = dataset.datasetReference?.datasetId;
          if (id) {
            ids.push(id);
          }
        }
        pageToken = payload.nextPageToken;
        if (pageToken && ids.length >= MAX_DATASETS) {
          throw new Error(
            `BigQuery project has more than ${MAX_DATASETS} datasets; set a default dataset`,
          );
        }
      } while (pageToken);
      return ids;
    },
    async getDataset(datasetId) {
      const sent = await send(new URL(datasetPath(datasetId), origin), { method: "GET" }, 10_000, true);
      if (sent.status !== 404) return { description: description(sent.payload) };
      // A missing dataset is absent. A missing project raises an error.
      const message = (sent.payload?.error as { message?: string } | undefined)?.message ?? "";
      if (/not found:\s*project/i.test(message)) {
        throw new BigQueryHttpError(404, `BigQuery API: ${message}`);
      }
      return null;
    },
    async createDataset(datasetId, options = {}) {
      await send(
        new URL(`${projectPath}/datasets`, origin),
        jsonInit("POST", {
          datasetReference: { projectId: config.projectId, datasetId },
          ...(options.description ? { description: options.description } : {}),
          ...(config.location ? { location: config.location } : {}),
        }),
        15_000,
      );
    },
    async deleteDataset(datasetId) {
      const url = new URL(datasetPath(datasetId), origin);
      url.searchParams.set("deleteContents", "true");
      await send(url, { method: "DELETE" }, 30_000, true);
    },
    async getTable(datasetId, tableId) {
      const sent = await send(new URL(tablePath(datasetId, tableId), origin), { method: "GET" }, 10_000, true);
      return sent.status === 404 ? null : { description: description(sent.payload) };
    },
    async listTables(datasetId) {
      const ids: string[] = [];
      let pageToken: string | undefined;
      do {
        const url = new URL(`${datasetPath(datasetId)}/tables`, origin);
        url.searchParams.set("maxResults", "1000");
        if (pageToken) url.searchParams.set("pageToken", pageToken);
        const sent = await send(url, { method: "GET" }, 10_000);
        const tables = (sent.payload?.tables ?? []) as Array<{ tableReference?: { tableId?: string } }>;
        for (const table of tables) {
          if (table.tableReference?.tableId) ids.push(table.tableReference.tableId);
        }
        pageToken = typeof sent.payload?.nextPageToken === "string" ? sent.payload.nextPageToken : undefined;
      } while (pageToken);
      return ids;
    },
    async createTable(datasetId, tableId, input) {
      await send(
        new URL(`${datasetPath(datasetId)}/tables`, origin),
        jsonInit("POST", {
          tableReference: { projectId: config.projectId, datasetId, tableId },
          schema: { fields: input.schema },
          ...(input.description ? { description: input.description } : {}),
        }),
        15_000,
      );
    },
    async deleteTable(datasetId, tableId) {
      await send(new URL(tablePath(datasetId, tableId), origin), { method: "DELETE" }, 15_000, true);
    },
    async insertRows(datasetId, tableId, rows, insertIdPrefix) {
      const sent = await send(
        new URL(`${tablePath(datasetId, tableId)}/insertAll`, origin),
        jsonInit("POST", {
          skipInvalidRows: false,
          ignoreUnknownValues: false,
          rows: rows.map((json, index) => ({ insertId: `${insertIdPrefix}_${index}`, json })),
        }),
        60_000,
      );
      const errors = (sent.payload?.insertErrors ?? []) as Array<{ errors?: Array<{ message?: string }> }>;
      if (errors.length > 0) {
        throw new Error(`BigQuery insert failed: ${errors[0]?.errors?.[0]?.message ?? "invalid row"}`);
      }
    },
    async loadRows(datasetId, tableId, input, timeoutMs = 300_000) {
      const deadline = Date.now() + timeoutMs;
      const jobId = `dash_seed_${tableId}_${randomBytes(6).toString("hex")}`;
      const job = {
        jobReference: { projectId: config.projectId, jobId, ...(config.location ? { location: config.location } : {}) },
        configuration: {
          load: {
            destinationTable: { projectId: config.projectId, datasetId, tableId },
            ...(input.description ? { destinationTableProperties: { description: input.description } } : {}),
            schema: { fields: input.schema },
            sourceFormat: "NEWLINE_DELIMITED_JSON",
            writeDisposition: "WRITE_TRUNCATE",
            createDisposition: "CREATE_IF_NEEDED",
          },
        },
      };
      const boundary = `dash_seed_${randomBytes(12).toString("hex")}`;
      const body = [
        `--${boundary}`,
        "Content-Type: application/json; charset=UTF-8",
        "",
        JSON.stringify(job),
        `--${boundary}`,
        "Content-Type: application/octet-stream",
        "",
        input.rows.map((row) => JSON.stringify(row)).join("\n"),
        `--${boundary}--`,
        "",
      ].join("\r\n");
      const url = new URL(`/upload${projectPath}/jobs`, origin);
      url.searchParams.set("uploadType", "multipart");
      let sent: { status: number; payload: Record<string, unknown> | null };
      try {
        sent = await send(
          url,
          { method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body },
          remaining(deadline),
        );
      } catch (error) {
        if (!googleApi && error instanceof BigQueryHttpError && [400, 404, 405, 500, 501].includes(error.status)) {
          throw new BigQueryUploadUnsupportedError(error.message);
        }
        throw error;
      }
      type JobStatus = { state?: string; errorResult?: { message?: string } };
      let status = sent.payload?.status as JobStatus | undefined;
      if (!status && !googleApi) {
        throw new BigQueryUploadUnsupportedError("BigQuery emulator did not return a load job");
      }
      const location = (sent.payload?.jobReference as { location?: string } | undefined)?.location ?? config.location;
      while (status?.state !== "DONE") {
        await new Promise((resolve) => setTimeout(resolve, 400));
        const poll = new URL(`${projectPath}/jobs/${encodeURIComponent(jobId)}`, origin);
        if (location) poll.searchParams.set("location", location);
        const next = await send(poll, { method: "GET" }, remaining(deadline));
        status = next.payload?.status as JobStatus | undefined;
      }
      if (status.errorResult) {
        throw new Error(`BigQuery load job failed: ${status.errorResult.message ?? "unknown error"}`);
      }
    },
    async end() {
      closed = true;
      cachedToken = undefined;
      pendingToken = undefined;
    },
  };
}
