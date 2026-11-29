import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { json } from "~/server/http";
import { listDatasets } from "~/server/services/datasets";

export const Route = createFileRoute("/api/datasets/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) {
          return auth;
        }
        return json({ datasets: await listDatasets(auth.workspace.id) });
      },
    },
  },
});
