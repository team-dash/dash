import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { triggerDatasetRefresh } from "~/server/refresh/actions";
import { readJsonBody, refreshJson, refreshAuthFailure } from "~/server/refresh/rest";

export const Route = createFileRoute("/api/refresh/trigger-dataset")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireWorkspace(request, "write");
        if (isResponse(auth)) return refreshAuthFailure(auth);
        const body = await readJsonBody(request);
        const datasetId = typeof body.datasetId === "string" ? body.datasetId : "";
        return refreshJson(await triggerDatasetRefresh(auth, datasetId));
      },
    },
  },
});
