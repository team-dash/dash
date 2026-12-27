import { refreshAuthFailure } from "~/server/refresh/rest";
import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { json } from "~/server/http";
import { getRefreshPolicies } from "~/server/refresh/tools";

export const Route = createFileRoute("/api/refresh/policies")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return refreshAuthFailure(auth);
        const datasetId = new URL(request.url).searchParams.get("datasetId") ?? undefined;
        const result = await getRefreshPolicies(auth, { datasetId });
        return json(result, { status: result.ok ? 200 : result.code === "not_found" ? 404 : result.code === "forbidden" || result.code === "role_forbidden" ? 403 : 400 });
      },
    },
  },
});
