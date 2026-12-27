import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { getRefreshHistory } from "~/server/refresh/actions";
import { refreshJson, refreshAuthFailure } from "~/server/refresh/rest";

export const Route = createFileRoute("/api/refresh/history")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return refreshAuthFailure(auth);
        const datasetId = new URL(request.url).searchParams.get("datasetId") ?? undefined;
        return refreshJson(await getRefreshHistory(auth, datasetId));
      },
    },
  },
});
