import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { API_TOKEN_SCOPES, type ApiTokenScope } from "@dash/core";
import { issueApiToken, listTokens } from "~/server/auth";
import { isResponse, requireUser, requireWorkspace } from "~/server/guard";
import { error, json, readJson } from "~/server/http";

const createSchema = z.object({
  name: z.string().min(1).max(80),
  scopes: z.array(z.enum(API_TOKEN_SCOPES)).min(1),
  expiresInDays: z.number().int().positive().max(365).optional(),
  role: z.enum(["data_analyst", "data_management"]).optional(),
});

export const Route = createFileRoute("/api/tokens/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireUser(request, "read");
        if (isResponse(auth)) {
          return auth;
        }
        if (auth.via === "token") {
          return error(403, "Session authentication required to manage tokens", "forbidden");
        }
        const { listAgentCredentials } = await import("~/server/agent-credentials");
        const tokens = await listTokens(auth.user.id);
        const credentials = (await listAgentCredentials(auth.user.id)).map((item) => ({
          workspaceId: item.workspaceId,
          id: item.id,
          kind: "token" as const,
          apiUserId: null,
          clientName: null,
          name: item.name,
          prefix: item.prefix,
          scopes: item.scopes,
          createdAt: item.createdAt,
          lastUsedAt: item.lastUsedAt,
          expiresAt: item.expiresAt,
          refreshRole: item.role,
        }));
        return json({ tokens: [...credentials, ...tokens] });
      },
      POST: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) {
          return auth;
        }
        if (auth.via === "token") {
          return error(403, "Session authentication required to manage tokens", "forbidden");
        }
        const parsed = createSchema.safeParse(await readJson(request));
        if (!parsed.success) {
          return error(400, "Invalid token payload", "invalid_body");
        }
        // This route issues agent tokens. An API token belongs to an API user, so that it can rotate.
        if (!parsed.data.scopes.includes("mcp")) {
          return error(400, "An agent token needs the mcp scope. Use /api/api-users for an API token.", "invalid_scope");
        }
        if (parsed.data.role !== "data_analyst" && parsed.data.role !== "data_management") {
          return error(400, "Select Data Analyst or Data Management.", "role_required");
        }
        const expiresAt = parsed.data.expiresInDays
          ? new Date(Date.now() + parsed.data.expiresInDays * 86_400_000).toISOString()
          : null;
        const issued = await issueApiToken({
          userId: auth.user.id,
          workspaceId: auth.workspace.id,
          name: parsed.data.name,
          scopes: parsed.data.scopes as ApiTokenScope[],
          expiresAt,
          refreshRole: parsed.data.role,
        });
        return json(
          {
            token: issued.token,
            record: issued.record,
          },
          { status: 201 },
        );
      },
    },
  },
});
