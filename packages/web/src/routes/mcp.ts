import { createFileRoute } from "@tanstack/react-router";
import { isGatewayAccessToken, isGatewayCredential } from "@dash/cloud";
import { isResponse, requireWorkspace } from "~/server/guard";
import { resolveGatewayCredential } from "~/server/gateway-auth";
import { mcpHandler } from "~/server/mcp";
import { withMcpChallenge } from "~/server/oauth";
import { bearerToken } from "~/server/http";

async function handle({ request }: { request: Request }) {
  const token = bearerToken(request);
  if (token && isGatewayAccessToken(token)) {
    return withMcpChallenge(
      request,
      new Response(JSON.stringify({ error: { message: "Authentication required", code: "unauthenticated" } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );
  }
  if (token && isGatewayCredential(token)) {
    const gateway = await resolveGatewayCredential(request);
    if (!gateway || isResponse(gateway)) {
      return withMcpChallenge(request, gateway ?? new Response(null, { status: 401 }));
    }
    return mcpHandler.fetch(request, {
      authInfo: {
        token: "gateway",
        clientId: gateway.user.id,
        scopes: gateway.scopes,
        extra: {
          workspaceId: gateway.workspace.id,
          via: "token",
          refreshRole: gateway.refreshRole,
        },
      },
    });
  }
  const auth = await requireWorkspace(request, "mcp");
  if (isResponse(auth)) {
    return withMcpChallenge(request, auth);
  }
  return mcpHandler.fetch(request, {
    authInfo: {
      token: bearerToken(request) ?? "session",
      clientId: auth.user.id,
      scopes: auth.scopes,
      extra: { workspaceId: auth.workspace.id, tokenId: auth.tokenId, refreshRole: auth.refreshRole, via: auth.via },
    },
  });
}

export const Route = createFileRoute("/mcp")({
  server: {
    handlers: {
      GET: handle,
      POST: handle,
      DELETE: handle,
    },
  },
});
