import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { isResponse, requireAdminSession } from "~/server/guard";
import { error, json, readJson } from "~/server/http";
import {
  DevSeedError,
  devSeedEnabled,
  getDevSeedErasePreview,
  getDevSeedPlan,
  getDevSeedState,
  startDevSeed,
  startDevSeedFresh,
  startDevSeedRemoval,
} from "~/server/services/dev-seed";
import { ServerClosingError } from "~/server/shutdown";

const sizeSchema = z.enum(["small", "standard"]);
const sourceIdSchema = z.string().min(1).max(64);
const startSchema = z.object({
  planId: z.string().min(1).max(64),
  size: sizeSchema,
  sourceId: sourceIdSchema.optional(),
  fresh: z.boolean().optional(),
});

function sourceIdFrom(request: Request): { ok: true; sourceId?: string } | { ok: false } {
  const raw = new URL(request.url).searchParams.get("sourceId");
  if (raw == null || raw.trim() === "") return { ok: true };
  const parsed = sourceIdSchema.safeParse(raw.trim());
  if (!parsed.success) return { ok: false };
  return { ok: true, sourceId: parsed.data };
}

function disabled(): Response {
  return error(404, "Not found", "not_found");
}

function failure(cause: unknown): Response {
  if (cause instanceof DevSeedError) return error(cause.status, cause.message, cause.code);
  if (cause instanceof ServerClosingError) return error(503, cause.message, "server_closing");
  throw cause;
}

/**
 * Demo seeding. Each method answers 404 unless DEMO_ENVIRONMENT is true.
 * It writes into data sources, so it needs an admin browser session.
 * API tokens and MCP cannot call it.
 */
export const Route = createFileRoute("/api/dev-seed")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!devSeedEnabled()) return disabled();
        const auth = await requireAdminSession(request);
        if (isResponse(auth)) return auth;
        const selected = sourceIdFrom(request);
        if (!selected.ok) return error(400, "Invalid seed request", "invalid_body");
        const size = sizeSchema.catch("standard").parse(new URL(request.url).searchParams.get("size") ?? "standard");
        try {
          const plan = await getDevSeedPlan(size, selected.sourceId);
          return json({ plan, state: await getDevSeedState(), erase: await getDevSeedErasePreview(selected.sourceId) });
        } catch (cause) {
          return failure(cause);
        }
      },
      POST: async ({ request }) => {
        if (!devSeedEnabled()) return disabled();
        const auth = await requireAdminSession(request);
        if (isResponse(auth)) return auth;
        const parsed = startSchema.safeParse(await readJson(request).catch(() => null));
        if (!parsed.success) return error(400, "Invalid seed request", "invalid_body");
        try {
          const start = parsed.data.fresh ? startDevSeedFresh : startDevSeed;
          return json({ state: await start(auth.user, parsed.data.planId, parsed.data.size, parsed.data.sourceId) }, { status: 202 });
        } catch (cause) {
          return failure(cause);
        }
      },
      DELETE: async ({ request }) => {
        if (!devSeedEnabled()) return disabled();
        const auth = await requireAdminSession(request);
        if (isResponse(auth)) return auth;
        const selected = sourceIdFrom(request);
        if (!selected.ok) return error(400, "Invalid seed request", "invalid_body");
        try {
          return json({ state: await startDevSeedRemoval(auth.user, selected.sourceId) }, { status: 202 });
        } catch (cause) {
          return failure(cause);
        }
      },
    },
  },
});
