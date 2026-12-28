import {
  gatewayOauthPreflight,
  gatewayOauthResponse,
  gatewayProtectedResourceMetadata,
} from "@dash/cloud";
import { gatewayOrigin, gatewayPathOn } from "~/server/cloud-gateway";

export const dynamic = "force-dynamic";

export function OPTIONS(): Response {
  return gatewayOauthPreflight();
}

export function GET(request: Request): Response {
  if (!gatewayPathOn()) {
    return Response.json({ ok: false, code: "not_found", message: "Not found." }, { status: 404 });
  }
  return gatewayOauthResponse({
    status: 200,
    body: gatewayProtectedResourceMetadata(gatewayOrigin(request)),
  });
}
