import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { getSchemaHash } from "~/server/refresh/tools";
import { refreshToolGate } from "~/server/refresh/permissions";
import { refreshJson, refreshAuthFailure } from "~/server/refresh/rest";

export const Route = createFileRoute("/api/refresh/schema-hash")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return refreshAuthFailure(auth);
        const url = new URL(request.url);
        const denied = await refreshToolGate(auth, "get_schema_hash");
        if (denied) return refreshJson(denied);
        const result = await getSchemaHash(auth, {
          dataSourceId: url.searchParams.get("dataSourceId") ?? undefined,
          datasetId: url.searchParams.get("datasetId") ?? undefined,
        });
        return refreshJson(result);
      },
    },
  },
});
