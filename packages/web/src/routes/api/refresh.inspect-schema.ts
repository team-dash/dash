import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { dataSourceAccess } from "~/server/services/data-sources";
import { inspectSchema } from "~/server/refresh/tools";
import { refreshToolGate } from "~/server/refresh/permissions";
import { refreshJson, refreshAuthFailure } from "~/server/refresh/rest";

export const Route = createFileRoute("/api/refresh/inspect-schema")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return refreshAuthFailure(auth);
        const dataSourceId = new URL(request.url).searchParams.get("dataSourceId") ?? "";
        const denied = await refreshToolGate(auth, "inspect_schema");
        if (denied) return refreshJson(denied);
        const result = await inspectSchema(dataSourceAccess(auth), dataSourceId);
        return refreshJson(result);
      },
    },
  },
});
