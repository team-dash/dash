import { refreshAuthFailure } from "~/server/refresh/rest";
import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { json } from "~/server/http";
import { updateDatasetRefreshSettings } from "~/server/refresh/tools";

export const Route = createFileRoute("/api/refresh/dataset-settings")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireWorkspace(request, "write");
        if (isResponse(auth)) return refreshAuthFailure(auth);
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return json({ ok: false, code: "invalid_request", message: "The payload is not JSON." }, { status: 400 });
        }
        const input = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
        const result = await updateDatasetRefreshSettings(auth, {
          datasetId: typeof input.datasetId === "string" ? input.datasetId : undefined,
          autoRefreshOnSourceUpdate: input.autoRefreshOnSourceUpdate,
          watermarkColumn: input.watermarkColumn,
        });
        const status = result.ok ? 200 : result.code === "not_found" ? 404 : result.code === "forbidden" || result.code === "role_forbidden" ? 403 : 400;
        return json(result, { status });
      },
    },
  },
});
