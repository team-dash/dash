import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireUser } from "~/server/guard";
import { json } from "~/server/http";
import { mergeFailure } from "~/merge/http";
import { mergeServices } from "~/merge/services";

export const Route = createFileRoute("/api/datasets/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireUser(request, "read");
        if (isResponse(auth)) return auth;
        try {
          const datasets = await mergeServices().importer.listDatasets();
          return json({ datasets });
        } catch (cause) {
          return mergeFailure(cause);
        }
      },
    },
  },
});
