import { cloudInstancesEnabled, normalizeHostname } from "@dash/cloud";
import { NextResponse } from "next/server";
import { cloudSwitchValue, resolveActiveHostname } from "~/server/cloud-instances";

/**
 * Map a hostname to the stored instance id.
 * The caller cannot supply an instance id.
 * The response omits the organization and the invite hash.
 */
export async function GET(request: Request): Promise<Response> {
  if (!cloudInstancesEnabled(cloudSwitchValue())) {
    return NextResponse.json(
      { error: { code: "not_found", message: "Not found." } },
      { status: 404 },
    );
  }
  const host = new URL(request.url).searchParams.get("host") ?? "";
  const hostname = normalizeHostname(host);
  if (!hostname) {
    return NextResponse.json(
      { error: { code: "unknown_host", message: "This host is not a Dash Cloud instance." } },
      { status: 404 },
    );
  }
  const instanceId = await resolveActiveHostname(hostname);
  if (!instanceId) {
    return NextResponse.json(
      { error: { code: "unknown_host", message: "This host is not a Dash Cloud instance." } },
      { status: 404 },
    );
  }
  return NextResponse.json({ instanceId });
}
