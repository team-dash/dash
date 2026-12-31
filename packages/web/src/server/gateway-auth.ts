import {
  cloudGatewayEnabled,
  credentialInstanceScopes,
  isGatewayCredential,
  verifyGatewayCredential,
} from "@dash/cloud";
import { findActiveMember, findUserByEmail } from "./auth.ts";
import { platformCollection } from "./db.ts";
import { bearerToken, error } from "./http.ts";
import { getWorkspace, WorkspaceError } from "./services/workspaces.ts";
import type { WorkspaceAuthContext } from "./http.ts";
import { organizationRefusal, type OrganizationRef } from "./tenancy/context.ts";
import { listActiveOrganizations } from "./tenancy/registry.ts";

interface InstanceDoc {
  _id: "instance";
  instanceId?: string;
}

async function storedInstanceId(): Promise<string | undefined> {
  return (await (await platformCollection<InstanceDoc>("cloud_instance")).findOne({ _id: "instance" }))?.instanceId;
}

/** The organization of a Dash Cloud instance. A gateway credential names no organization, so there must be only one. */
export async function gatewayOrganization(): Promise<OrganizationRef | undefined> {
  if (!cloudGatewayEnabled(process.env.DASH_CLOUD_GATEWAY)) return undefined;
  const [organization, ...others] = await listActiveOrganizations();
  return others.length === 0 ? organization : undefined;
}

/** Resolve a short-lived gateway credential. The external Cloud token is not accepted. */
export async function resolveGatewayCredential(
  request: Request,
): Promise<WorkspaceAuthContext | Response | undefined> {
  const token = bearerToken(request);
  if (!token || !isGatewayCredential(token)) return undefined;
  // A refusal means that no organization is clear for this request.
  if (!cloudGatewayEnabled(process.env.DASH_CLOUD_GATEWAY) || organizationRefusal()) {
    return error(401, "Authentication required", "unauthenticated");
  }
  const secret = process.env.DASH_CLOUD_GATEWAY_SECRET;
  const instanceId = process.env.DASH_CLOUD_INSTANCE_ID?.trim() || (await storedInstanceId());
  if (!secret || !instanceId) {
    return error(401, "Authentication required", "unauthenticated");
  }
  const claims = await verifyGatewayCredential({ token, secret, instanceId });
  if (!claims) {
    return error(401, "Authentication required", "unauthenticated");
  }
  const row = await findUserByEmail(claims.email.trim().toLowerCase());
  const user = row && (await findActiveMember(row._id));
  if (!user) {
    return error(401, "Authentication required", "unauthenticated");
  }
  const requested = request.headers.get("x-dash-workspace-id");
  if (requested && requested !== claims.wks) {
    return error(403, "This token belongs to a different workspace", "forbidden");
  }
  try {
    const workspace = await getWorkspace(user, claims.wks);
    const scopes = credentialInstanceScopes(claims);
    if (scopes.includes("write") && workspace.role === "viewer") {
      return error(403, "Editor access required", "forbidden");
    }
    return {
      user: user,
      scopes,
      via: "token",
      tokenKind: "oauth",
      workspaceId: claims.wks,
      workspace,
      refreshRole: scopes.includes("write") ? "data_management" : "data_analyst",
    };
  } catch (cause) {
    if (cause instanceof WorkspaceError) {
      return error(cause.status, cause.message, "workspace_access");
    }
    throw cause;
  }
}
