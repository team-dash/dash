import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { error, json } from "~/server/http";
import { DatasetError, datasetViewer, getDataset, setDatasetVisibility } from "~/server/services/datasets";

export const Route = createFileRoute("/api/datasets/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return auth;
        const dataset = await getDataset(datasetViewer(auth), params.id);
        if (!dataset) return error(404, "Dataset not found", "not_found");
        return json({ dataset });
      },
      /** Change who can see the dataset. An API token cannot do this, so a leaked token cannot share data. */
      PATCH: async ({ request, params }) => {
        const auth = await requireWorkspace(request, "write");
        if (isResponse(auth)) return auth;
        if (auth.via === "token") {
          return error(403, "Session authentication required to change dataset access", "forbidden");
        }
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return error(400, "The payload is not JSON.", "invalid_body");
        }
        if (!body || typeof body !== "object" || Array.isArray(body) || !("visibility" in body)) {
          return error(400, "The payload has no visibility.", "invalid_body");
        }
        if (Object.keys(body).length !== 1) return error(400, "The payload has an unknown field.", "invalid_body");
        try {
          const dataset = await setDatasetVisibility(datasetViewer(auth), params.id, body.visibility);
          return json({ dataset });
        } catch (cause) {
          if (cause instanceof DatasetError) return error(cause.status, cause.message, cause.code);
          throw cause;
        }
      },
    },
  },
});
