import { handleBetterAuth } from "~/server/passwordless/handler";

export function GET(request: Request): Promise<Response> {
  return handleBetterAuth(request);
}

export function POST(request: Request): Promise<Response> {
  return handleBetterAuth(request);
}
