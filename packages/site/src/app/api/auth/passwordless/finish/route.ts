import { NextResponse } from "next/server";
import { PASSWORDLESS_INVALID_PATH } from "~/lib/passwordless";
import { isProduction } from "~/server/env";
import { authSessionCookieName } from "~/server/passwordless/config";
import { exchangePasswordlessSession } from "~/server/passwordless/exchange";
import { publicOrigin } from "~/server/passwordless/origin";
import { SESSION_COOKIE } from "~/server/sessions";

function withSession(response: NextResponse, token: string, expiresAt: Date): NextResponse {
  response.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: isProduction(),
    path: "/",
    expires: expiresAt,
  });
  response.cookies.set(authSessionCookieName(), "", {
    httpOnly: true,
    sameSite: "lax",
    secure: isProduction(),
    path: "/",
    maxAge: 0,
  });
  return response;
}

/** The email link lands here and receives a Dash Cloud session. */
export async function GET(request: Request): Promise<Response> {
  const result = await exchangePasswordlessSession(request);
  if (!result.ok) {
    if (result.reason === "off") {
      return NextResponse.json({ error: { message: result.message } }, { status: 404 });
    }
    return NextResponse.redirect(new URL(PASSWORDLESS_INVALID_PATH, publicOrigin(request)));
  }
  const response = NextResponse.redirect(new URL("/account/", publicOrigin(request)));
  return withSession(response, result.token, result.expiresAt);
}

/** The code form calls this after Better Auth accepts the code. */
export async function POST(request: Request): Promise<Response> {
  const result = await exchangePasswordlessSession(request);
  if (!result.ok) {
    const status = result.reason === "off" ? 404 : result.reason === "unconfigured" ? 503 : 401;
    return NextResponse.json({ error: { message: result.message } }, { status });
  }
  const response = NextResponse.json({ ok: true });
  return withSession(response, result.token, result.expiresAt);
}
