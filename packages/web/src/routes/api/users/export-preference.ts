import { isDataSourceKind, type DataSourceKind } from "@dash/core";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { isResponse, requireSession, requireUser } from "~/server/guard";
import { error, json, readJson } from "~/server/http";
import { ExportPreferenceError, getExportPreference, setExportPreference } from "~/server/services/export-preference";

const bodySchema = z.union([
  z.null(),
  z.object({
    dataSourceId: z.string().min(1).max(80),
    provider: z.string().refine((value): value is DataSourceKind => isDataSourceKind(value)),
    targetName: z.string().min(1).max(140),
  }),
]);

export const Route = createFileRoute("/api/users/export-preference")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireUser(request, "read");
        if (isResponse(auth)) {
          return auth;
        }
        return json({ preference: await getExportPreference(auth.user.id) });
      },
      PATCH: async ({ request }) => {
        const auth = await requireSession(request, "write", "change your export destination");
        if (isResponse(auth)) {
          return auth;
        }
        const parsed = bodySchema.safeParse(await readJson(request));
        if (!parsed.success) {
          return error(400, "Invalid export destination", "invalid_body");
        }
        try {
          const preference = await setExportPreference(auth.user.id, parsed.data);
          return json({ preference });
        } catch (cause) {
          if (cause instanceof ExportPreferenceError) {
            return error(400, cause.message, "export_preference");
          }
          const message = cause instanceof Error ? cause.message : "Could not save the export destination.";
          return error(400, message, "export_preference");
        }
      },
    },
  },
});
