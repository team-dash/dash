import { cloudInstancesEnabled } from "@dash/cloud";
import { NextResponse } from "next/server";
import { cloudCaller } from "./cloud-auth";
import { cloudSwitchValue } from "./cloud-instances";

export function hidden(): NextResponse {
  return NextResponse.json(
    { ok: false, code: "not_found", message: "Not found." },
    { status: 404 },
  );
}

export function unauthorized(): NextResponse {
  return NextResponse.json(
    { ok: false, code: "unauthorized", message: "Sign in is required." },
    { status: 401 },
  );
}

export function statusFor(code: string): number {
  if (code === "not_found") return 404;
  if (code === "unauthorized") return 401;
  if (code === "hostname_taken" || code === "instance_limit") return 409;
  if (code === "invalid_state" || code === "grace_period") return 409;
  return 400;
}

export async function requireCloudOwner(
  request: Request,
): Promise<
  | { error: NextResponse; current?: undefined }
  | { error?: undefined; current: NonNullable<Awaited<ReturnType<typeof cloudCaller>>> }
> {
  if (!cloudInstancesEnabled(cloudSwitchValue())) return { error: hidden() };
  const current = await cloudCaller(request);
  if (!current) return { error: unauthorized() };
  if (current.account.role !== "owner") return { error: hidden() };
  return { current };
}

export function opResponse(
  result: { ok: boolean; code?: string } & Record<string, unknown>,
  successStatus = 200,
): NextResponse {
  if (result.ok) return NextResponse.json(result, { status: successStatus });
  return NextResponse.json(result, { status: statusFor(result.code ?? "operation_failed") });
}
