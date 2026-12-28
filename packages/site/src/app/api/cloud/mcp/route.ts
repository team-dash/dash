import { NextResponse } from "next/server";
import { requireCloudOwner } from "~/server/cloud-http";
import { handleCloudMcp } from "~/server/cloud-mcp";

export async function POST(request: Request): Promise<Response> {
  const auth = await requireCloudOwner(request);
  if (auth.error) return auth.error;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error." } },
      { status: 400 },
    );
  }
  const result = await handleCloudMcp(
    body,
    auth.current.organization._id,
    auth.current.account._id,
  );
  if (result === null) return new NextResponse(null, { status: 204 });
  return NextResponse.json(result);
}
