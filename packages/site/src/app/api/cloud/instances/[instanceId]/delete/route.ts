import { NextResponse } from "next/server";
import { opResponse, requireCloudOwner } from "~/server/cloud-http";
import { deleteInstanceOp } from "~/server/cloud-instances";

export async function POST(
  request: Request,
  context: { params: Promise<{ instanceId: string }> },
): Promise<Response> {
  const auth = await requireCloudOwner(request);
  if (auth.error) return auth.error;
  const { instanceId } = await context.params;
  let body: { confirmText?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { ok: false, code: "invalid_request", message: "The request body is not valid." },
      { status: 400 },
    );
  }
  if (typeof body.confirmText !== "string") {
    return NextResponse.json(
      { ok: false, code: "invalid_request", message: "Type the instance hostname to delete it." },
      { status: 400 },
    );
  }
  return opResponse(
    await deleteInstanceOp(
      auth.current.organization._id,
      auth.current.account._id,
      instanceId,
      body.confirmText,
    ),
  );
}
