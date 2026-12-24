import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { listRefreshDatasets } from "~/server/refresh/actions";
import { refreshJson } from "~/server/refresh/rest";

export const Route = createFileRoute("/api/refresh/datasets")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return auth;
        return refreshJson(await listRefreshDatasets(auth));
      },
    },
  },
});
