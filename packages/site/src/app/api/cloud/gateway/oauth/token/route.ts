import {
  type GatewayGrant,
  gatewayOauthPreflight,
  gatewayOauthResponse,
  gatewayTokenRequest,
} from "@dash/cloud";
import { gatewayOauthLimited, gatewayOrigin, gatewayPathOn } from "~/server/cloud-gateway";
import { MongoGatewayMembership } from "~/server/cloud-gateway-membership";
import { MongoGatewayOAuthStore } from "~/server/cloud-gateway-store";

export const dynamic = "force-dynamic";

export function OPTIONS(): Response {
  return gatewayOauthPreflight();
}

export async function POST(request: Request): Promise<Response> {
  if (!gatewayPathOn()) {
    return Response.json({ ok: false, code: "not_found", message: "Not found." }, { status: 404 });
  }
  const limited = await gatewayOauthLimited(request, "token");
  if (limited) return limited;
  return gatewayOauthResponse(
    await gatewayTokenRequest(
      new MongoGatewayOAuthStore(),
      request,
      gatewayOrigin(request),
      new Date(),
      grantStillAuthorized,
    ),
  );
}

async function grantStillAuthorized(grant: GatewayGrant): Promise<boolean> {
  const membership = new MongoGatewayMembership();
  if (!(await membership.accountStillOwner(grant.accountId, grant.organizationId))) return false;
  const instance = await membership.instanceForOrg(grant.organizationId, grant.instanceId);
  if (!instance) return false;
  if (instance.observedStatus !== "active" || instance.hostnameReleasedAt) return false;
  const email = await membership.accountEmail(grant.accountId);
  if (!email) return false;
  return Boolean(await membership.workspaceAccess(instance, email, grant.workspaceId));
}
