import {
  CloudInstancesDisabledError,
  cloudInstancesEnabled,
  HostnameTakenError,
  ProvisionError,
} from "@dash/cloud";
import { NextResponse } from "next/server";
import {
  cloudSwitchValue,
  listInstancesForSession,
  provisionForOrganization,
  publicInstance,
} from "~/server/cloud-instances";
import { getCurrentAccount } from "~/server/current-account";

function hidden(): NextResponse {
  return NextResponse.json(
    { error: { code: "not_found", message: "Not found." } },
    { status: 404 },
  );
}

export async function GET(): Promise<Response> {
  if (!cloudInstancesEnabled(cloudSwitchValue())) return hidden();
  const current = await getCurrentAccount();
  if (!current) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Sign in is required." } },
      { status: 401 },
    );
  }
  const rows = await listInstancesForSession(current.organization._id);
  return NextResponse.json({ instances: rows.map(publicInstance) });
}

export async function POST(request: Request): Promise<Response> {
  if (!cloudInstancesEnabled(cloudSwitchValue())) return hidden();
  const current = await getCurrentAccount();
  if (!current) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Sign in is required." } },
      { status: 401 },
    );
  }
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
      { error: { code: "invalid_body", message: "The request body is not valid." } },
      { status: 400 },
    );
  }
  // The session organization is the only organization that can receive the instance.
  // A caller-supplied organization id or instance id does not grant access.
  void body.organizationId;
  void body.instanceId;
  // A caller-supplied hostname does not become the instance host.
  void body.hostname;
  if (typeof body.displayName !== "string") {
    return NextResponse.json(
      { error: { code: "invalid_body", message: "The display name is required." } },
      { status: 400 },
    );
  }
  if (typeof body.slug !== "string") {
    return NextResponse.json(
      { error: { code: "invalid_body", message: "The instance slug is required." } },
      { status: 400 },
    );
  }
  try {
    const result = await provisionForOrganization({
      organizationId: current.organization._id,
      displayName: body.displayName,
      slug: body.slug,
    });
    return NextResponse.json(
      {
        instance: publicInstance(result.instance),
        ownerInviteToken: result.ownerInviteToken,
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof CloudInstancesDisabledError) return hidden();
    if (error instanceof HostnameTakenError) {
      return NextResponse.json(
        { error: { code: "hostname_taken", message: "This hostname is already reserved." } },
        { status: 409 },
      );
    }
    if (error instanceof ProvisionError) {
      return NextResponse.json(
        { error: { code: error.code, message: error.message } },
        { status: 400 },
      );
    }
    throw error;
  }
}
