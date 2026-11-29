import { z } from "zod";
import { error } from "../server/http.ts";
import { DatasetServiceError, MergeExecutionError, MergeSpecError } from "./errors.ts";

export const exportBodySchema = z.object({
  datasetId: z.string().min(1).max(80),
  providerId: z.string().min(1).max(80),
  providerLabel: z.string().min(1).max(120),
});

export const preferenceBodySchema = z.object({
  providerId: z.string().min(1).max(80).nullable(),
  providerLabel: z.string().max(120).nullable(),
  autoExport: z.boolean(),
});

export function invalidMergeBody(): Response {
  return error(400, "The merge request is not valid.", "invalid_body");
}

export async function parseBody<T>(request: Request, schema: z.ZodType<T>): Promise<T | Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return invalidMergeBody();
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) return invalidMergeBody();
  return parsed.data;
}

export function isParseFailure<T>(value: T | Response): value is Response {
  return value instanceof Response;
}

export function mergeFailure(cause: unknown): Response {
  if (cause instanceof DatasetServiceError) {
    return error(statusForService(cause.code), cause.message, cause.code);
  }
  if (cause instanceof MergeSpecError || cause instanceof MergeExecutionError) {
    return error(400, cause.message, cause instanceof MergeSpecError ? cause.code : "merge_failed");
  }
  const message = cause instanceof Error ? cause.message : "The merge failed.";
  return error(400, message, "merge_failed");
}

function statusForService(code: string): number {
  if (code === "not_found") return 404;
  if (code === "export_confirmation" || code === "export_conflict") return 409;
  if (code === "export_unsupported") return 422;
  if (code === "export_failed") return 502;
  if (code === "import_failed") return 500;
  return 400;
}
