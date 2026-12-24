import type { ApiTokenScope } from "@dash/core";
import type { WorkspaceAuthContext } from "../http.ts";

type RefreshFailure = { ok: false; code: string; message: string };

export type RefreshRole = "data_management" | "data_analyst";

export interface RefreshActor {
  userId: string;
  workspaceId: string;
  canEdit: boolean;
  canManage: boolean;
  scopes: readonly ApiTokenScope[];
  /**
   * Phase 5 fills this role.
   * An absent value keeps the current creator or manager rule.
   */
  refreshRole?: RefreshRole | null;
}

export function refreshActor(auth: WorkspaceAuthContext): RefreshActor {
  return {
    userId: auth.user.id,
    workspaceId: auth.workspace.id,
    canEdit: auth.workspace.role !== "viewer",
    canManage: auth.workspace.canManage,
    scopes: auth.scopes,
  };
}

/**
 * Phase 5 adds the Data Management check here.
 * Current callers have no refresh role, so this gate returns null.
 */
export function refreshRoleGate(actor: RefreshActor, required: RefreshRole): RefreshFailure | null {
  if (actor.refreshRole == null) return null;
  if (actor.refreshRole !== required) {
    return {
      ok: false,
      code: "role_forbidden",
      message: "This action needs the Data Management role.",
    };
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
