import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { error, json } from "~/server/http";
import { dataSourceAccess, getDataSource } from "~/server/services/data-sources";
import { testDataSourceConnection } from "~/server/services/query";

export const Route = createFileRoute("/api/data-sources/$id/connect")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) {
          return auth;
        }
        const access = dataSourceAccess(auth);
        if (!(await getDataSource(access, params.id))) {
          return error(404, "Data source not found", "not_found");
        }
        return json({ result: await testDataSourceConnection(access, params.id) });
      },
    },
  },
});
