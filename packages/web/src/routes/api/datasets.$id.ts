import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { error, json } from "~/server/http";
import { getDataset } from "~/server/services/datasets";

export const Route = createFileRoute("/api/datasets/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return auth;
        const dataset = await getDataset(auth.workspace.id, params.id);
        if (!dataset) return error(404, "Dataset not found", "not_found");
        return json({ dataset });
      },
    },
  },
});
