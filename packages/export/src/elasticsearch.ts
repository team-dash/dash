import { elasticsearchSession, type ElasticsearchSession } from "@dash/adapter-elasticsearch";
import type { ElasticsearchConnectionConfig } from "@dash/core";
import { ExportFailedError, asExportError, scrubMessage } from "./errors.ts";
import type { DatasetExporter } from "./job.ts";
import {
  fieldNamesFromMapping,
  openSearchIndexExporter,
  type SearchIndexApi,
} from "./search-index.ts";

const MAX_BODY = 8_000_000;
const REQUEST_TIMEOUT_MS = 30_000;

/** Open an Elasticsearch exporter. The first write opens the connection. */
export function openElasticsearchExporter(config: ElasticsearchConnectionConfig): DatasetExporter {
  const session = elasticsearchSession(config);
  return openSearchIndexExporter("elasticsearch", elasticsearchApi(session), async () => undefined);
}

function elasticsearchApi(session: ElasticsearchSession): SearchIndexApi {
  const fail = (cause: unknown): never => {
    throw asExportError(cause, session.secrets);
  };
  return {
    async exists(index) {
      const response = await request(session, "HEAD", `/${index}`, undefined).catch(fail);
      return response.status === 200;
    },
    async create(index, properties) {
      await request(session, "PUT", `/${index}`, {
        settings: { number_of_replicas: 0 },
        mappings: { dynamic: "strict", properties },
      }).catch(fail);
    },
    async fieldNames(index) {
      const response = await request(session, "GET", `/${index}/_mapping`, undefined).catch(fail);
      return fieldNamesFromMapping(response.body);
    },
    async write(index, documents) {
      if (documents.length === 0) {
        return;
      }
      const response = await request(session, "POST", "/_bulk?refresh=wait_for", bulkBody(index, documents), true).catch(
        fail,
      );
      const failure = bulkFailure(response.body);
      if (failure) {
        throw new ExportFailedError(scrubMessage(failure, session.secrets));
      }
    },
    async remove(index) {
      const response = await request(session, "DELETE", `/${index}`, undefined).catch(fail);
      if (response.status !== 200 && response.status !== 404) {
        throw new ExportFailedError(scrubMessage(reasonOf(response.body), session.secrets));
      }
    },
    async copy(from, to) {
      const response = await request(session, "POST", "/_reindex?refresh=true", {
        source: { index: from },
        dest: { index: to },
      }).catch(fail);
      const failure = reindexFailure(response.body);
      if (failure) {
        throw new ExportFailedError(scrubMessage(failure, session.secrets));
      }
    },
  };
}

function bulkBody(index: string, documents: readonly Record<string, unknown>[]): string {
  let text = "";
  for (const document of documents) {
    text += `${JSON.stringify({ index: { _index: index } })}\n${JSON.stringify(document)}\n`;
  }
  return text;
}

interface HttpResult {
  status: number;
  body: unknown;
}

async function request(
  session: ElasticsearchSession,
  method: "GET" | "PUT" | "POST" | "DELETE" | "HEAD",
  path: string,
  body: unknown,
  ndjson = false,
): Promise<HttpResult> {
  assertExportPath(path);
  const url = new URL(path, session.origin);
  if (url.origin !== new URL(session.origin).origin) {
    throw new ExportFailedError("Elasticsearch request failed.");
  }
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      redirect: "manual",
      signal: timeout,
      headers: {
        Authorization: session.authorization,
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": ndjson ? "application/x-ndjson" : "application/json" }),
      },
      ...(body === undefined ? {} : { body: ndjson ? String(body) : JSON.stringify(body) }),
    });
  } catch (error) {
    if (timeout.aborted) {
      throw new ExportFailedError("Elasticsearch request timed out.");
    }
    throw new ExportFailedError(scrubMessage(error instanceof Error ? error.message : "Elasticsearch request failed.", session.secrets));
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new ExportFailedError("Elasticsearch refused a redirect.");
  }
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel();
    throw new ExportFailedError(
      response.status === 401 ? "Elasticsearch rejected the credentials." : "Elasticsearch denied permission.",
    );
  }
  const payload = await readBody(response);
  if (response.status === 404 || (response.status >= 200 && response.status < 300)) {
    return { status: response.status, body: payload };
  }
  throw new ExportFailedError(scrubMessage(reasonOf(payload), session.secrets));
}

function assertExportPath(path: string): void {
  const index = "[a-z][a-z0-9_-]{0,254}";
  const allowed =
    path === "/_bulk?refresh=wait_for" ||
    path === "/_reindex?refresh=true" ||
    new RegExp(`^/${index}$`).test(path) ||
    new RegExp(`^/${index}/_mapping$`).test(path);
  if (!allowed || path.includes("//") || path.includes("\\") || path.includes("\0")) {
    throw new ExportFailedError("Elasticsearch request failed.");
  }
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length === 0) {
    return null;
  }
  if (text.length > MAX_BODY) {
    throw new ExportFailedError("Elasticsearch response exceeded the size limit.");
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ExportFailedError("Elasticsearch returned an unexpected response.");
  }
}

function reasonOf(body: unknown): string {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return "Elasticsearch request failed.";
  }
  const error = (body as { error?: unknown }).error;
  if (typeof error === "string" && error.length > 0 && error.length < 300) {
    return error;
  }
  if (error && typeof error === "object" && !Array.isArray(error)) {
    const reason = (error as { reason?: unknown }).reason;
    if (typeof reason === "string" && reason.length > 0 && reason.length < 300) {
      return reason;
    }
  }
  return "Elasticsearch request failed.";
}

function bulkFailure(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return null;
  }
  if ((body as { errors?: unknown }).errors !== true) {
    return null;
  }
  const items = (body as { items?: unknown }).items;
  if (!Array.isArray(items)) {
    return "Elasticsearch rejected a bulk write.";
  }
  for (const item of items) {
    if (!item || typeof item !== "object") {
      continue;
    }
    for (const action of Object.values(item as Record<string, unknown>)) {
      if (!action || typeof action !== "object") {
        continue;
      }
      const error = (action as { error?: unknown }).error;
      if (error && typeof error === "object" && !Array.isArray(error)) {
        const reason = (error as { reason?: unknown }).reason;
        if (typeof reason === "string" && reason.length > 0) {
          return reason.slice(0, 300);
        }
      }
    }
  }
  return "Elasticsearch rejected a bulk write.";
}

function reindexFailure(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return null;
  }
  const failures = (body as { failures?: unknown }).failures;
  if (!Array.isArray(failures) || failures.length === 0) {
    return null;
  }
  const first = failures[0];
  if (first && typeof first === "object") {
    const cause = (first as { cause?: { reason?: unknown } }).cause;
    if (typeof cause?.reason === "string" && cause.reason.length > 0) {
      return cause.reason.slice(0, 300);
    }
  }
  return "Elasticsearch could not copy the index.";
}
