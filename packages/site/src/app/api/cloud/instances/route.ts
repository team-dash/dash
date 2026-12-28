import { NextResponse } from "next/server";
import { hidden, opResponse, requireCloudOwner } from "~/server/cloud-http";
import { createInstanceOp, listInstancesOp } from "~/server/cloud-instances";

export async function GET(request: Request): Promise<Response> {
  const auth = await requireCloudOwner(request);
  if (auth.error) return auth.error;
  return opResponse(await listInstancesOp(auth.current.organization._id, auth.current.account._id));
}

export async function POST(request: Request): Promise<Response> {
  const auth = await requireCloudOwner(request);
  if (auth.error) return auth.error;
  let body: {
    displayName?: unknown;
    slug?: unknown;
    hostname?: unknown;
    organizationId?: unknown;
    instanceId?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { ok: false, code: "invalid_request", message: "The request body is not valid." },
      { status: 400 },
    );
  }
  // The session organization is the only organization that can receive the instance.
  // A caller-supplied organization id or instance id does not grant access.
  void body.organizationId;
  void body.instanceId;
  // A caller-supplied hostname does not become the instance host.
  void body.hostname;
  if (typeof body.displayName !== "string" || typeof body.slug !== "string") {
    return NextResponse.json(
      { ok: false, code: "invalid_request", message: "The display name and slug are required." },
      { status: 400 },
    );
  }
  const result = await createInstanceOp(auth.current.organization._id, auth.current.account._id, {
    displayName: body.displayName,
    slug: body.slug,
  });
  if (!result.ok && result.code === "not_found") return hidden();
  return opResponse(result, 201);
}
