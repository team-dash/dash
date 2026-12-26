import { randomId } from "../crypto.ts";
import { nowIso, refreshAudit } from "../db.ts";
import type { WorkspaceAuthContext } from "../http.ts";

export async function writeRefreshAudit(
  auth: WorkspaceAuthContext,
  input: {
    action: string;
    targetKind: string;
    targetId: string;
    result: "ok" | "denied" | "error";
    code?: string | null;
  },
): Promise<void> {
  await (await refreshAudit()).insertOne({
    _id: randomId(),
    workspaceId: auth.workspace.id,
    actorUserId: auth.user.id,
    credentialId: auth.tokenId ?? null,
    action: input.action,
    targetKind: input.targetKind,
    targetId: input.targetId,
    result: input.result,
    code: input.code ?? null,
    createdAt: nowIso(),
  });
}
