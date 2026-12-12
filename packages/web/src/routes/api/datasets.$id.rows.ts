import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { error, json } from "~/server/http";
import { DatasetError, datasetViewer, parseDatasetPage, readDatasetPage } from "~/server/services/datasets";

function failure(cause: unknown): Response {
  if (cause instanceof DatasetError) return error(cause.status, cause.message, cause.code);
  throw cause;
}

export const Route = createFileRoute("/api/datasets/$id/rows")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return auth;
        const url = new URL(request.url);
        try {
          const page = parseDatasetPage(url.searchParams.get("offset"), url.searchParams.get("limit"));
          const rows = await readDatasetPage(datasetViewer(auth), params.id, page.offset, page.limit);
          if (!rows) return error(404, "Dataset not found", "not_found");
          return json(rows);
        } catch (cause) {
          return failure(cause);
        }
      },
    },
  },
});
