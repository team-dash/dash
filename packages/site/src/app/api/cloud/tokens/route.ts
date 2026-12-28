import { newAuditRecord } from "@dash/cloud";
import { NextResponse } from "next/server";
import { opResponse, requireCloudOwner } from "~/server/cloud-http";
import { MongoCloudAuditStore } from "~/server/cloud-registry";
import { issueCloudApiToken } from "~/server/cloud-tokens";

export async function POST(request: Request): Promise<Response> {
  const auth = await requireCloudOwner(request);
  if (auth.error) return auth.error;
  const issued = await issueCloudApiToken(auth.current.account._id, auth.current.organization._id);
  await new MongoCloudAuditStore().append(
    newAuditRecord({
      organizationId: auth.current.organization._id,
      actorId: auth.current.account._id,
      action: "issue_token",
      ok: true,
    }),
  );
  return opResponse({ ok: true, tokenId: issued.tokenId, token: issued.token }, 201);
}

export async function GET(): Promise<Response> {
  return NextResponse.json(
    { ok: false, code: "not_found", message: "Not found." },
    { status: 404 },
  );
}
