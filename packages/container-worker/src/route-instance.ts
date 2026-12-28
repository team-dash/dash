import { routeHostname, type RouteDecision } from "@dash/cloud/routing";
import { DEV_INSTANCE } from "./container-env.ts";

export type RegistryEnv = {
  DASH_CLOUD_INSTANCES?: string;
  DASH_CLOUD_BASE_DOMAIN?: string;
  CLOUD_REGISTRY_ORIGIN?: string;
};

/** Look up an active hostname in the Cloud registry. */
export async function lookupRegistryHostname(
  origin: string,
  hostname: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | undefined> {
  const url = new URL("/api/cloud/resolve", origin);
  url.searchParams.set("host", hostname);
  const response = await fetchImpl(url);
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error("The instance registry is not available.");
  const body = (await response.json()) as { instanceId?: unknown };
  return typeof body.instanceId === "string" && /^[a-f0-9]{32}$/.test(body.instanceId)
    ? body.instanceId
    : undefined;
}

/** Choose the container name. The switch stays off unless the value is true. */
export async function routeContainerInstance(
  hostHeader: string | undefined,
  env: RegistryEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<RouteDecision> {
  return routeHostname({
    switchValue: env.DASH_CLOUD_INSTANCES,
    hostHeader,
    baseDomain: env.DASH_CLOUD_BASE_DOMAIN,
    defaultInstanceId: DEV_INSTANCE,
    lookup: async (hostname) => {
      const origin = env.CLOUD_REGISTRY_ORIGIN?.trim();
      if (!origin) throw new Error("The instance registry is not available.");
      return lookupRegistryHostname(origin, hostname, fetchImpl);
    },
  });
}
