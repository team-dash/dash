import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { json } from "~/server/http";
import { dataSourceAccess } from "~/server/services/data-sources";
import { inspectSchema } from "~/server/refresh/tools";

export const Route = createFileRoute("/api/refresh/inspect-schema")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return auth;
        const dataSourceId = new URL(request.url).searchParams.get("dataSourceId") ?? "";
        const result = await inspectSchema(dataSourceAccess(auth), dataSourceId);
        return json(result, { status: result.ok ? 200 : result.code === "not_found" ? 404 : 400 });
      },
    },
  },
});
