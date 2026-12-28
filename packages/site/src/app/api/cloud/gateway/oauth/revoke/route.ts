import { gatewayOauthPreflight, gatewayOauthResponse, gatewayRevokeRequest } from "@dash/cloud";
import { gatewayOauthLimited, gatewayPathOn } from "~/server/cloud-gateway";
import { MongoGatewayOAuthStore } from "~/server/cloud-gateway-store";

export const dynamic = "force-dynamic";

export function OPTIONS(): Response {
  return gatewayOauthPreflight();
}

export async function POST(request: Request): Promise<Response> {
  if (!gatewayPathOn()) {
    return Response.json({ ok: false, code: "not_found", message: "Not found." }, { status: 404 });
  }
  const limited = await gatewayOauthLimited(request, "revoke");
  if (limited) return limited;
  return gatewayOauthResponse(await gatewayRevokeRequest(new MongoGatewayOAuthStore(), request));
}
