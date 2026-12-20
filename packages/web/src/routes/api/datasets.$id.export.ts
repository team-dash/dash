import { createFileRoute } from "@tanstack/react-router";
import type { ExportReport } from "@dash/core";
import { z } from "zod";
import { isResponse, requireWorkspace } from "~/server/guard";
import { error, json, readJson } from "~/server/http";
import { dataSourceAccess } from "~/server/services/data-sources";
import { exportWorkspaceDataset } from "~/server/services/dataset-export";
import { datasetViewer } from "~/server/services/datasets";
import { getExportPreference } from "~/server/services/export-preference";

const bodySchema = z.object({
  dataSourceId: z.string().min(1).max(80).optional(),
  mode: z.enum(["create", "append", "replace"]).optional(),
  confirmReplace: z.boolean().optional(),
  targetName: z.string().min(1).max(63).optional(),
  namespace: z.string().min(1).max(63).optional(),
});

export const Route = createFileRoute("/api/datasets/$id/export")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const auth = await requireWorkspace(request, "write");
        if (isResponse(auth)) {
          return auth;
        }
        const parsed = bodySchema.safeParse(await readJson(request));
        if (!parsed.success) {
          return error(400, "Invalid export payload", "invalid_body");
        }
        const preference = await getExportPreference(auth.workspace.id);
        const report = await exportWorkspaceDataset({
          viewer: datasetViewer(auth),
          access: dataSourceAccess(auth),
          datasetId: params.id,
          preference,
          ...(parsed.data.dataSourceId ? { dataSourceId: parsed.data.dataSourceId } : {}),
          ...(parsed.data.targetName ? { targetName: parsed.data.targetName } : {}),
          ...(parsed.data.namespace ? { namespace: parsed.data.namespace } : {}),
          ...(parsed.data.mode ? { mode: parsed.data.mode } : {}),
          confirmReplace: parsed.data.confirmReplace === true,
        });
        return json(httpReport(report), { status: statusFor(report) });
      },
    },
  },
});

function statusFor(report: ExportReport): number {
  if (report.ok) return 200;
  if (report.code === "not_found") return 404;
  if (report.code === "export_confirmation" || report.code === "export_conflict") return 409;
  if (report.code === "export_unsupported") return 422;
  if (report.code === "export_schema") return 400;
  return 502;
}

/** Keep `error.message` for the app client. The other fields are for a model. */
function httpReport(report: ExportReport): ExportReport & { error?: { message: string; code: string } } {
  if (report.ok) return report;
  return { ...report, error: { message: report.message, code: report.code } };
}
