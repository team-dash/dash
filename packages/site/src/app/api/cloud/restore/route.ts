import { NextResponse } from "next/server";
import { opResponse, requireCloudOwner } from "~/server/cloud-http";
import { restoreInstanceOp } from "~/server/cloud-instances";

export async function POST(request: Request): Promise<Response> {
  const auth = await requireCloudOwner(request);
  if (auth.error) return auth.error;
  let body: { backupId?: unknown; targetInstanceId?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { ok: false, code: "invalid_request", message: "The request body is not valid." },
      { status: 400 },
    );
  }
  if (typeof body.backupId !== "string" || typeof body.targetInstanceId !== "string") {
    return NextResponse.json(
      {
        ok: false,
        code: "invalid_request",
        message: "backupId and targetInstanceId are required.",
      },
      { status: 400 },
    );
  }
  return opResponse(
    await restoreInstanceOp(
      auth.current.organization._id,
      auth.current.account._id,
      body.backupId,
      body.targetInstanceId,
    ),
  );
}
