import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { error, json, readJson } from "~/server/http";
import { dataSourceAccess } from "~/server/services/data-sources";
import { DatasetError } from "~/server/services/datasets";
import { previewBuiltDataset } from "~/server/services/dataset-build";

function failure(cause: unknown): Response {
  if (cause instanceof DatasetError) return error(cause.status, cause.message, cause.code);
  throw cause;
}

export const Route = createFileRoute("/api/datasets/preview")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return auth;
        const body = await readJson(request);
        const spec = body && typeof body === "object" && !Array.isArray(body) ? (body as { spec?: unknown }).spec : undefined;
        try {
          return json({ preview: await previewBuiltDataset(dataSourceAccess(auth), spec) });
        } catch (cause) {
          return failure(cause);
        }
      },
    },
  },
});
