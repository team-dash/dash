import type { ApiTokenScope } from "@dash/core";
import type { WorkspaceAuthContext } from "../http.ts";
import { writeRefreshAudit } from "./audit.ts";
import { refreshRoleOf, toolAllowedForRole, type RefreshRole } from "./roles.ts";

type RefreshFailure = { ok: false; code: string; message: string };

export type { RefreshRole };

export interface RefreshActor {
  userId: string;
  workspaceId: string;
  canEdit: boolean;
  canManage: boolean;
  scopes: readonly ApiTokenScope[];
  via: "session" | "token";
  refreshRole: RefreshRole;
  tokenId?: string;
}

export function refreshActor(auth: WorkspaceAuthContext): RefreshActor {
  return {
    userId: auth.user.id,
    workspaceId: auth.workspace.id,
    canEdit: auth.workspace.role !== "viewer",
    canManage: auth.workspace.canManage,
    scopes: auth.scopes,
    via: auth.via,
    refreshRole: auth.via === "session" ? "data_management" : refreshRoleOf(auth.refreshRole),
    tokenId: auth.tokenId,
  };
}

const ROLE_FORBIDDEN: RefreshFailure = {
  ok: false,
  code: "role_forbidden",
  message: "This action needs the Data Management role.",
};

/**
 * One gate for MCP and REST.
 * A token with no role is Data Analyst.
 * A session uses the signed-in person, not an agent role.
 */
export async function refreshToolGate(
  auth: WorkspaceAuthContext,
  tool: string,
): Promise<RefreshFailure | null> {
  const actor = refreshActor(auth);
  if (toolAllowedForRole(tool, actor.refreshRole)) return null;
  await writeRefreshAudit(auth, {
    action: tool,
    targetKind: "tool",
    targetId: tool,
    result: "denied",
    code: "role_forbidden",
  });
  return ROLE_FORBIDDEN;
}

export function refreshRoleGate(actor: RefreshActor, required: RefreshRole): RefreshFailure | null {
  if (required === "data_management" && actor.refreshRole !== "data_management") {
    return ROLE_FORBIDDEN;
  }
  return null;
}

/** Write scope, editor access, the role gate, then creator or manager. */
export function refreshSettingsWriteGate(
  actor: RefreshActor,
  dataset: { createdBy: string; workspaceId: string },
): RefreshFailure | null {
  if (!actor.scopes.includes("write") || !actor.canEdit) {
    return { ok: false, code: "forbidden", message: "Write access is required." };
  }
  const roleFailure = refreshRoleGate(actor, "data_management");
  if (roleFailure) return roleFailure;
  if (dataset.workspaceId !== actor.workspaceId) {
    return { ok: false, code: "not_found", message: "The id is missing or not available in this workspace." };
  }
  if (dataset.createdBy !== actor.userId && !actor.canManage) {
    return {
      ok: false,
      code: "forbidden",
      message: "Only the creator or a workspace manager can change refresh settings.",
    };
  }
  return null;
}
