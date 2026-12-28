import { gatewayPathOn, handleGatewayRequest } from "~/server/cloud-gateway";

export const dynamic = "force-dynamic";

async function handle(request: Request): Promise<Response> {
  if (!gatewayPathOn()) {
    return Response.json({ ok: false, code: "not_found", message: "Not found." }, { status: 404 });
  }
  return handleGatewayRequest(request);
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
export const OPTIONS = handle;
