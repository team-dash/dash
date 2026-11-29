import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireUser } from "~/server/guard";
import { json } from "~/server/http";
import { exportBodySchema, isParseFailure, mergeFailure, parseBody } from "~/merge/http";
import { mergeServices } from "~/merge/services";

export const Route = createFileRoute("/api/datasets/export")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireUser(request, "write");
        if (isResponse(auth)) return auth;
        const parsed = await parseBody(request, exportBodySchema);
        if (isParseFailure(parsed)) return parsed;
        try {
          const result = await mergeServices().exporter.exportDataset(parsed);
          return json({ export: result });
        } catch (cause) {
          return mergeFailure(cause);
        }
      },
    },
  },
});
