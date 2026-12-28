import { cloudInstancesEnabled } from "@dash/cloud";
import { NextResponse } from "next/server";
import { cloudSwitchValue, instanceForSession, publicInstance } from "~/server/cloud-instances";
import { getCurrentAccount } from "~/server/current-account";

export async function GET(
  _request: Request,
  context: { params: Promise<{ instanceId: string }> },
): Promise<Response> {
  if (!cloudInstancesEnabled(cloudSwitchValue())) {
    return NextResponse.json(
      { error: { code: "not_found", message: "Not found." } },
      { status: 404 },
    );
  }
  const current = await getCurrentAccount();
  if (!current) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Sign in is required." } },
      { status: 401 },
    );
  }
  const { instanceId } = await context.params;
  const instance = await instanceForSession(current.organization._id, instanceId);
  if (!instance) {
    return NextResponse.json(
      { error: { code: "not_found", message: "Not found." } },
      { status: 404 },
    );
  }
  return NextResponse.json({ instance: publicInstance(instance) });
}
