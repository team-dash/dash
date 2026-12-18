import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { error, json, readJson } from "~/server/http";
import { dataSourceAccess } from "~/server/services/data-sources";
import { suggestBuiltKeys } from "~/server/services/dataset-build";
import { DatasetError } from "~/server/services/datasets";

function failure(cause: unknown): Response {
  if (cause instanceof DatasetError) return error(cause.status, cause.message, cause.code);
  throw cause;
}

export const Route = createFileRoute("/api/datasets/suggest-keys")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return auth;
        const body = await readJson(request);
        const record = body && typeof body === "object" && !Array.isArray(body) ? (body as { left?: { dataSourceId?: string; resource?: string }; right?: { dataSourceId?: string; resource?: string } }) : {};
        try {
          return json(await suggestBuiltKeys(dataSourceAccess(auth), record.left, record.right));
        } catch (cause) {
          return failure(cause);
        }
      },
    },
  },
});
