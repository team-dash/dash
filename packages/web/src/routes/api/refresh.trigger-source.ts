import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { triggerSourceRefresh } from "~/server/refresh/actions";
import { readJsonBody, refreshJson, refreshAuthFailure } from "~/server/refresh/rest";

export const Route = createFileRoute("/api/refresh/trigger-source")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireWorkspace(request, "write");
        if (isResponse(auth)) return refreshAuthFailure(auth);
        const body = await readJsonBody(request);
        const sourceId = typeof body.dataSourceId === "string" ? body.dataSourceId : "";
        return refreshJson(await triggerSourceRefresh(auth, sourceId));
      },
    },
  },
});
