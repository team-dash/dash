import { NextResponse } from "next/server";
import { opResponse, requireCloudOwner } from "~/server/cloud-http";
import { upgradeInstanceOp } from "~/server/cloud-instances";

export async function POST(
  request: Request,
  context: { params: Promise<{ instanceId: string }> },
): Promise<Response> {
  const auth = await requireCloudOwner(request);
  if (auth.error) return auth.error;
  const { instanceId } = await context.params;
  let body: { appVersion?: unknown; image?: unknown; size?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { ok: false, code: "invalid_request", message: "The request body is not valid." },
      { status: 400 },
    );
  }
  return opResponse(
    await upgradeInstanceOp(auth.current.organization._id, auth.current.account._id, instanceId, {
      appVersion: typeof body.appVersion === "string" ? body.appVersion : undefined,
      image: typeof body.image === "string" ? body.image : undefined,
      size: typeof body.size === "string" ? body.size : undefined,
    }),
  );
}
