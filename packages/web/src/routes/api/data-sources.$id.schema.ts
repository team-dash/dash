import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { error, json } from "~/server/http";
import { sanitizeConnectionMessage } from "~/server/refresh/failure";
import { dataSourceAccess, getDataSource } from "~/server/services/data-sources";
import { schemaForDataSource } from "~/server/services/query";

const SCHEMA_FAILED = {
  ok: false as const,
  code: "schema_failed",
  message: "Dash could not read the source schema.",
};

function schemaFailureReason(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : SCHEMA_FAILED.message;
  return sanitizeConnectionMessage(raw, SCHEMA_FAILED.message);
}

export const Route = createFileRoute("/api/data-sources/$id/schema")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) {
          return auth;
        }
        const access = dataSourceAccess(auth);
        if (!(await getDataSource(access, params.id))) {
          return error(404, "Data source not found", "not_found");
        }
        try {
          return json({ schema: await schemaForDataSource(access, params.id) });
        } catch (cause) {
          if (cause instanceof Error && cause.message === "Data source not found") {
            return error(404, "Data source not found", "not_found");
          }
          console.error(
            `The schema read failed for source ${params.id}. ${schemaFailureReason(cause)}`,
          );
          return json(SCHEMA_FAILED, { status: 502 });
        }
      },
    },
  },
});
