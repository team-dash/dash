import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { error, json, readJson } from "~/server/http";
import { publicOrigin } from "~/server/oauth";
import { dataSourceAccess } from "~/server/services/data-sources";
import { saveBuiltDataset } from "~/server/services/dataset-build";
import { DatasetError, datasetViewer } from "~/server/services/datasets";

function failure(cause: unknown): Response {
  if (cause instanceof DatasetError) return error(cause.status, cause.message, cause.code);
  throw cause;
}

export const Route = createFileRoute("/api/datasets/build")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireWorkspace(request, "write");
        if (isResponse(auth)) return auth;
        const body = await readJson(request);
        const record =
          body && typeof body === "object" && !Array.isArray(body)
            ? (body as { name?: unknown; spec?: unknown; acknowledgeGuard?: unknown; overwrite?: unknown })
            : {};
        try {
          const summary = await saveBuiltDataset({
            viewer: datasetViewer(auth),
            access: dataSourceAccess(auth),
            origin: publicOrigin(request),
            name: typeof record.name === "string" ? record.name : "",
            spec: record.spec,
            acknowledgeGuard: record.acknowledgeGuard === true,
            overwrite: record.overwrite === true,
            tokenId: auth.tokenId ?? null,
          });
          return json({ summary }, { status: 201 });
        } catch (cause) {
          return failure(cause);
        }
      },
    },
  },
});
