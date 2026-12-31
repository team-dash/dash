import {
  cloudGatewayEnabled,
  credentialInstanceScopes,
  isGatewayCredential,
  verifyGatewayCredential,
} from "@dash/cloud";
import { isActiveAccount, toPublicUser } from "./auth.ts";
import { settingsCollection, users } from "./db.ts";
import { bearerToken, error } from "./http.ts";
import { getWorkspace, WorkspaceError } from "./services/workspaces.ts";
import type { WorkspaceAuthContext } from "./http.ts";

async function storedInstanceId(): Promise<string | undefined> {
  const row = await (await settingsCollection<{ _id: string; instanceId?: string }>("settings"))
    .findOne({ _id: "cloud_instance" });
  return typeof row?.instanceId === "string" ? row.instanceId : undefined;
}

/** Resolve a short-lived gateway credential. The external Cloud token is not accepted. */
export async function resolveGatewayCredential(
  request: Request,
): Promise<WorkspaceAuthContext | Response | undefined> {
  const token = bearerToken(request);
  if (!token || !isGatewayCredential(token)) return undefined;
  if (!cloudGatewayEnabled(process.env.DASH_CLOUD_GATEWAY)) {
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
  const email = claims.email.trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const user = await (await users()).findOne({
    email: { $regex: `^${email}$`, $options: "i" },
  });
  if (!user || !isActiveAccount(user)) {
    return error(401, "Authentication required", "unauthenticated");
  }
  const requested = request.headers.get("x-dash-workspace-id");
  if (requested && requested !== claims.wks) {
    return error(403, "This token belongs to a different workspace", "forbidden");
  }
  try {
    const workspace = await getWorkspace(toPublicUser(user), claims.wks);
    const scopes = credentialInstanceScopes(claims);
    if (scopes.includes("write") && workspace.role === "viewer") {
      return error(403, "Editor access required", "forbidden");
    }
    return {
      user: toPublicUser(user),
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
