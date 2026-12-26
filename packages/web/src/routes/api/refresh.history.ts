import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { getRefreshHistory } from "~/server/refresh/actions";
import { refreshJson } from "~/server/refresh/rest";

export const Route = createFileRoute("/api/refresh/history")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return auth;
        const datasetId = new URL(request.url).searchParams.get("datasetId") ?? undefined;
        return refreshJson(await getRefreshHistory(auth, datasetId));
      },
    },
  },
});
