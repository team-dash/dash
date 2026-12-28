import {
  CloudflareContainersProvider,
  cloudBaseDomain,
  cloudGatewayPathEnabled,
  type GatewayDeps,
  handleGatewayMcp,
  normalizeHostname,
  RecordedContainerRuntime,
} from "@dash/cloud";
import { MongoGatewayMembership } from "./cloud-gateway-membership";
import {
  MongoGatewayAuditStore,
  MongoGatewayOAuthStore,
  MongoGatewayRateLimiter,
} from "./cloud-gateway-store";
import { cloudSwitchValue } from "./cloud-instances";
import { publicOrigin } from "./passwordless/origin";

export function cloudGatewaySwitchValue(): string | undefined {
  return process.env.DASH_CLOUD_GATEWAY;
}

export function cloudGatewaySecret(): string | undefined {
  return process.env.DASH_CLOUD_GATEWAY_SECRET;
}

export function gatewayPathOn(): boolean {
  return cloudGatewayPathEnabled(cloudSwitchValue(), cloudGatewaySwitchValue());
}

export function gatewayOrigin(request: Request): string {
  const configured = process.env.DASH_PUBLIC_URL?.trim();
  if (configured && URL.canParse(configured)) return new URL(configured).origin;
  return publicOrigin(request);
}

function transport() {
  const provider = new CloudflareContainersProvider(new RecordedContainerRuntime());
  return {
    async wake(instanceId: string): Promise<void> {
      await provider.wake(instanceId);
    },
    async call(instance: { hostname: string }, request: Request): Promise<Response> {
      const host = normalizeHostname(instance.hostname);
      const base = cloudBaseDomain(process.env.DASH_CLOUD_BASE_DOMAIN);
      if (!host || !base || host === base || !host.endsWith(`.${base}`)) {
        throw new Error("The instance host is not valid.");
      }
      const url = new URL(request.url);
      url.protocol = "https:";
      url.host = host;
      url.pathname = "/mcp";
      url.search = "";
      url.hash = "";
      return fetch(new Request(url, request), { redirect: "manual" });
    },
  };
}

export function gatewayDeps(request: Request): GatewayDeps {
  return {
    instancesSwitch: cloudSwitchValue(),
    gatewaySwitch: cloudGatewaySwitchValue(),
    secret: cloudGatewaySecret(),
    origin: gatewayOrigin(request),
    store: new MongoGatewayOAuthStore(),
    membership: new MongoGatewayMembership(),
    transport: transport(),
    rateLimiter: new MongoGatewayRateLimiter(),
    audit: new MongoGatewayAuditStore(),
    clientKey: clientKey(request),
  };
}

export async function handleGatewayRequest(request: Request): Promise<Response> {
  return handleGatewayMcp(request, gatewayDeps(request));
}

function clientKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || "local";
}

/** Rate-limit a public OAuth endpoint. A refused call returns 429. */
export async function gatewayOauthLimited(
  request: Request,
  action: string,
): Promise<Response | undefined> {
  const limited = await new MongoGatewayRateLimiter().hit(
    `oauth:${action}:${clientKey(request)}`,
    30,
    60_000,
  );
  if (limited.ok) return undefined;
  return Response.json(
    { error: "temporarily_unavailable", error_description: "Too many requests." },
    {
      status: 429,
      headers: { "retry-after": String(limited.retryAfterSeconds), "cache-control": "no-store" },
    },
  );
}
