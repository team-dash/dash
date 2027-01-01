import { randomId } from "../crypto.ts";
import { daysFromNow, nowIso, refreshAudit } from "../db.ts";
import type { WorkspaceAuthContext } from "../http.ts";

const AUDIT_DAYS = 365;

export async function writeRefreshAudit(
  auth: WorkspaceAuthContext,
  input: {
    action: string;
    targetKind: string;
    targetId: string;
    result: "ok" | "denied" | "error";
    code?: string | null;
    detail?: string | null;
  },
): Promise<void> {
  await writeRefreshAuditRecord({
    workspaceId: auth.workspace.id,
    actorUserId: auth.user.id,
    credentialId: auth.tokenId ?? null,
    action: input.action,
    targetKind: input.targetKind,
    targetId: input.targetId,
    result: input.result,
    code: input.code ?? null,
    detail: input.detail ?? null,
  });
}

/** Append one audit row. A scan or a job runner uses this path when no caller is present. */
export async function writeRefreshAuditRecord(input: {
  workspaceId: string;
  actorUserId: string;
  credentialId?: string | null;
  action: string;
  targetKind: string;
  targetId: string;
  result: "ok" | "denied" | "error";
  code?: string | null;
  detail?: string | null;
}): Promise<void> {
  await (await refreshAudit()).insertOne({
    _id: randomId(),
    workspaceId: input.workspaceId,
    actorUserId: input.actorUserId,
    credentialId: input.credentialId ?? null,
    action: input.action,
    targetKind: input.targetKind,
    targetId: input.targetId,
    result: input.result,
    code: input.code ?? null,
    detail: input.detail ?? null,
    createdAt: nowIso(),
    expireAt: daysFromNow(AUDIT_DAYS),
  });
}
