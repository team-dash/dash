import {
  approveGatewayAuthorization,
  checkGatewayAuthorizationRequest,
  denyGatewayAuthorization,
  type GatewayScope,
  parseGatewayScopes,
} from "@dash/cloud";
import { NextResponse } from "next/server";
import { findAccount } from "~/server/accounts";
import { cloudCaller } from "~/server/cloud-auth";
import { gatewayOrigin, gatewayPathOn } from "~/server/cloud-gateway";
import { MongoGatewayMembership } from "~/server/cloud-gateway-membership";
import { MongoGatewayOAuthStore } from "~/server/cloud-gateway-store";
import { hidden } from "~/server/cloud-http";
import { listInstancesForSession } from "~/server/cloud-instances";

export const dynamic = "force-dynamic";

function originAllowed(request: Request): boolean {
  const origin = request.headers.get("origin");
  return origin === gatewayOrigin(request);
}

export async function GET(request: Request): Promise<Response> {
  if (!gatewayPathOn()) return hidden();
  const current = await cloudCaller(request);
  if (!current) {
    return NextResponse.json(
      { ok: false, code: "unauthorized", message: "Sign in is required." },
      { status: 401 },
    );
  }
  if (current.account.role !== "owner") return hidden();
  const url = new URL(request.url);
  const checked = await checkGatewayAuthorizationRequest(
    new MongoGatewayOAuthStore(),
    url.searchParams,
    gatewayOrigin(request),
  );
  if (!checked.ok) {
    return NextResponse.json({
      client: null,
      error: { message: checked.message },
      redirectTo: checked.redirectTo ?? null,
    });
  }
  const instances = (
    await listInstancesForSession(current.organization._id, current.account._id)
  ).filter((row) => row.observedStatus === "active");
  const membership = new MongoGatewayMembership();
  const choices = [];
  for (const instance of instances) {
    const workspaces = await membership.listWorkspaces(instance, current.account.email);
    choices.push({
      instanceId: instance.instanceId,
      displayName: instance.displayName,
      hostname: instance.hostname,
      workspaces,
    });
  }
  return NextResponse.json({
    client: {
      name: checked.request.client.name,
      redirectHost: new URL(checked.request.redirectUri).host,
    },
    organization: { id: current.organization._id, name: current.organization.name },
    requestedScopes: checked.request.requestedScopes,
    instances: choices,
  });
}

export async function POST(request: Request): Promise<Response> {
  if (!gatewayPathOn()) return hidden();
  if (!originAllowed(request)) {
    return NextResponse.json(
      { ok: false, code: "forbidden", message: "The origin is not valid." },
      { status: 403 },
    );
  }
  const current = await cloudCaller(request);
  if (!current) {
    return NextResponse.json(
      { ok: false, code: "unauthorized", message: "Sign in is required." },
      { status: 401 },
    );
  }
  if (current.account.role !== "owner") return hidden();
  let body: {
    query?: unknown;
    decision?: unknown;
    instanceId?: unknown;
    workspaceId?: unknown;
    scopes?: unknown;
    organizationId?: unknown;
  };
  try {
    const text = await request.text();
    if (text.length > 16_384) {
      return NextResponse.json(
        { ok: false, code: "invalid_request", message: "The request body is not valid." },
        { status: 400 },
      );
    }
    body = JSON.parse(text) as typeof body;
  } catch {
    return NextResponse.json(
      { ok: false, code: "invalid_request", message: "The request body is not valid." },
      { status: 400 },
    );
  }
  void body.organizationId;
  if (typeof body.query !== "string") {
    return NextResponse.json(
      { ok: false, code: "invalid_request", message: "The query is required." },
      { status: 400 },
    );
  }
  const checked = await checkGatewayAuthorizationRequest(
    new MongoGatewayOAuthStore(),
    new URLSearchParams(body.query.startsWith("?") ? body.query.slice(1) : body.query),
    gatewayOrigin(request),
  );
  if (!checked.ok) {
    return NextResponse.json(
      {
        ok: false,
        message: checked.message,
        redirectTo: checked.redirectTo ?? null,
      },
      { status: 400 },
    );
  }
  if (body.decision === "deny") {
    return NextResponse.json({ redirectTo: denyGatewayAuthorization(checked.request) });
  }
  if (body.decision !== "approve") {
    return NextResponse.json(
      { ok: false, code: "invalid_request", message: "The decision is not valid." },
      { status: 400 },
    );
  }
  if (typeof body.instanceId !== "string" || typeof body.workspaceId !== "string") {
    return NextResponse.json(
      { ok: false, code: "invalid_request", message: "The instance and workspace are required." },
      { status: 400 },
    );
  }
  const account = await findAccount(current.account._id);
  if (!account || account.organization._id !== current.organization._id) return hidden();
  const membership = new MongoGatewayMembership();
  const instance = await membership.instanceForOrg(current.organization._id, body.instanceId);
  if (!instance) return hidden();
  if (instance.observedStatus !== "active" || instance.hostnameReleasedAt) return hidden();
  const access = await membership.workspaceAccess(
    instance,
    current.account.email,
    body.workspaceId,
  );
  if (!access) return hidden();
  const requested = Array.isArray(body.scopes)
    ? parseGatewayScopes(
        body.scopes.filter((item): item is string => typeof item === "string").join(" "),
      )
    : checked.request.requestedScopes;
  const allowed = requested.filter((scope) =>
    checked.request.requestedScopes.length === 0
      ? true
      : checked.request.requestedScopes.includes(scope),
  );
  if (allowed.length === 0) {
    return NextResponse.json(
      { ok: false, code: "invalid_request", message: "Select one or more scopes." },
      { status: 400 },
    );
  }
  const scopes: GatewayScope[] = allowed;
  if (
    (scopes.includes("dashboard:write") || scopes.includes("dataset:export")) &&
    access.role === "viewer"
  ) {
    return NextResponse.json(
      { ok: false, code: "forbidden", message: "A viewer cannot grant write access." },
      { status: 403 },
    );
  }
  const redirectTo = await approveGatewayAuthorization({
    store: new MongoGatewayOAuthStore(),
    request: checked.request,
    accountId: current.account._id,
    organizationId: current.organization._id,
    instanceId: instance.instanceId,
    workspaceId: body.workspaceId,
    scopes,
  });
  return NextResponse.json({ redirectTo });
}
