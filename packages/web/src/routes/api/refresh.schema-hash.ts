import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { json } from "~/server/http";
import { getSchemaHash } from "~/server/refresh/tools";

export const Route = createFileRoute("/api/refresh/schema-hash")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return auth;
        const url = new URL(request.url);
        const result = await getSchemaHash(auth, {
          dataSourceId: url.searchParams.get("dataSourceId") ?? undefined,
          datasetId: url.searchParams.get("datasetId") ?? undefined,
        });
        return json(result, { status: result.ok ? 200 : result.code === "not_found" ? 404 : 400 });
      },
    },
  },
});
