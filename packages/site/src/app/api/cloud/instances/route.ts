import { NextResponse } from "next/server";
import { opResponse, requireCloudOwner } from "~/server/cloud-http";
import { listInstancesOp } from "~/server/cloud-instances";

export async function GET(request: Request): Promise<Response> {
  const auth = await requireCloudOwner(request);
  if (auth.error) return auth.error;
  return opResponse(await listInstancesOp(auth.current.organization._id, auth.current.account._id));
}

/** Stable error when a signed-in owner tries to create an instance on the site. */
export const INSTANCE_CONTACT_REQUIRED = {
  ok: false,
  code: "contact_required",
  message: "Contact us to get an instance.",
} as const;

export async function POST(request: Request): Promise<Response> {
  const auth = await requireCloudOwner(request);
  if (auth.error) return auth.error;
  return NextResponse.json(INSTANCE_CONTACT_REQUIRED, { status: 403 });
}
