import { gatewayOauthPreflight, gatewayOauthResponse, registerGatewayClient } from "@dash/cloud";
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
  const limited = await gatewayOauthLimited(request, "register");
  if (limited) return limited;
  const text = await request.text();
  if (text.length > 16_384) {
    return gatewayOauthResponse({
      status: 400,
      body: {
        error: "invalid_client_metadata",
        error_description: "The client metadata is not valid.",
      },
    });
  }
  let body: unknown;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    return gatewayOauthResponse({
      status: 400,
      body: {
        error: "invalid_client_metadata",
        error_description: "The client metadata is not valid.",
      },
    });
  }
  return gatewayOauthResponse(await registerGatewayClient(new MongoGatewayOAuthStore(), body));
}
