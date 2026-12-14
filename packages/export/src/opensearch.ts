import {
  createOpenSearchClient,
  openSearchSecrets,
  openSearchSession,
} from "@dash/adapter-opensearch";
import type { OpenSearchConnectionConfig } from "@dash/core";
import { ExportFailedError, asExportError, scrubMessage } from "./errors.ts";
import type { DatasetExporter } from "./job.ts";
import { fieldNamesFromMapping, openSearchIndexExporter, type SearchIndexApi } from "./search-index.ts";

type OpenSearchClient = ReturnType<typeof createOpenSearchClient>;

/** Open an OpenSearch exporter. The client connects on the first write. */
export function openOpenSearchExporter(config: OpenSearchConnectionConfig): DatasetExporter {
  const session = openSearchSession(config);
  const secrets = openSearchSecrets(config);
  let client: OpenSearchClient | undefined;
  const api = openSearchApi(() => {
    client ??= createOpenSearchClient(session);
    return client;
  }, secrets);
  return openSearchIndexExporter("opensearch", api, async () => {
    const current = client;
    client = undefined;
    if (current) {
      await current.close();
    }
  });
}

function openSearchApi(client: () => OpenSearchClient, secrets: readonly string[]): SearchIndexApi {
  const fail = (cause: unknown): never => {
    throw asExportError(cause, secrets);
  };
  return {
    async exists(index) {
      try {
        const response = await client().indices.exists({ index });
        return response.statusCode === 200 || response.body === true;
      } catch (cause) {
        if (statusCode(cause) === 404) {
          return false;
        }
        return fail(cause);
      }
    },
    async create(index, properties) {
      try {
        const params = {
          index,
          body: {
            settings: { number_of_replicas: 0 },
            mappings: { dynamic: "strict", properties },
          },
        } as Parameters<OpenSearchClient["indices"]["create"]>[0];
        await client().indices.create(params);
      } catch (cause) {
        fail(cause);
      }
    },
    async fieldNames(index) {
      try {
        const response = await client().indices.getMapping({ index });
        return fieldNamesFromMapping(response.body);
      } catch (cause) {
        return fail(cause);
      }
    },
    async write(index, documents) {
      if (documents.length === 0) {
        return;
      }
      try {
        const response = await client().bulk({
          refresh: "wait_for",
          body: bulkActions(index, documents),
        });
        const failure = bulkFailure(response.body);
        if (failure) {
          throw new ExportFailedError(scrubMessage(failure, secrets));
        }
      } catch (cause) {
        fail(cause);
      }
    },
    async remove(index) {
      try {
        await client().indices.delete({ index });
      } catch (cause) {
        if (statusCode(cause) === 404) {
          return;
        }
        fail(cause);
      }
    },
    async copy(from, to) {
      try {
        const response = await client().reindex({
          refresh: true,
          body: { source: { index: from }, dest: { index: to } },
        });
        const failure = reindexFailure(response.body);
        if (failure) {
          throw new ExportFailedError(scrubMessage(failure, secrets));
        }
      } catch (cause) {
        fail(cause);
      }
    },
  };
}

function bulkActions(
  index: string,
  documents: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
  const body: Record<string, unknown>[] = [];
  for (const document of documents) {
    body.push({ index: { _index: index } });
    body.push(document);
  }
  return body;
}

function statusCode(cause: unknown): number | undefined {
  if (!cause || typeof cause !== "object") {
    return undefined;
  }
  const direct = (cause as { statusCode?: unknown }).statusCode;
  if (typeof direct === "number") {
    return direct;
  }
  const meta = (cause as { meta?: { statusCode?: unknown } }).meta;
  if (typeof meta?.statusCode === "number") {
    return meta.statusCode;
  }
  return undefined;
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
    return "OpenSearch rejected a bulk write.";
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
  return "OpenSearch rejected a bulk write.";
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
  return "OpenSearch could not copy the index.";
}
