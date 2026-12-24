import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { error, json } from "~/server/http";
import { issueAgentCredential } from "~/server/agent-credentials";
import { isRefreshRole } from "~/server/refresh/roles";

export const Route = createFileRoute("/api/agent-credentials")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return auth;
        if (auth.via === "token") return error(403, "Session authentication required to manage tokens", "forbidden");
        let body: Record<string, unknown> = {};
        try {
          const parsed = await request.json();
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
        } catch {
          return error(400, "Invalid credential payload", "invalid_body");
        }
        if (typeof body.name !== "string" || !body.name.trim()) {
          return error(400, "Give a name.", "invalid_body");
        }
        if (!isRefreshRole(body.role)) {
          return error(400, "Select Data Analyst or Data Management.", "role_required");
        }
        const write = body.write === true && auth.workspace.role !== "viewer";
        const issued = await issueAgentCredential({
          userId: auth.user.id,
          workspaceId: auth.workspace.id,
          name: body.name.trim(),
          scopes: write ? ["read", "write", "mcp"] : ["read", "mcp"],
          role: body.role,
          expiresAt: new Date(Date.now() + 90 * 86_400_000).toISOString(),
        });
        return json({ secret: issued.secret, record: issued.record }, { status: 201 });
      },
    },
  },
});
