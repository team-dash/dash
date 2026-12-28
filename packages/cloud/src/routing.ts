import { instanceHostname, instanceSlugFromHost } from "./hostname.ts";
import { cloudInstancesEnabled } from "./switch.ts";

export type HostnameLookup = (hostname: string) => Promise<string | undefined>;

export type RouteDecision =
  | { ok: true; instanceId: string }
  | { ok: false; status: 404 | 503; code: string; message: string };

/**
 * Choose the container name for a request.
 * When the switch is off, the caller keeps the current instance name.
 * When the switch is on, only a host under the configured base domain can resolve.
 * A caller-supplied instance id is not an input.
 */
export async function routeHostname(input: {
  switchValue: string | undefined;
  hostHeader: string | undefined;
  baseDomain: string | undefined;
  defaultInstanceId: string;
  lookup: HostnameLookup;
}): Promise<RouteDecision> {
  if (!cloudInstancesEnabled(input.switchValue)) {
    return { ok: true, instanceId: input.defaultInstanceId };
  }
  if (!input.baseDomain?.trim()) {
    return {
      ok: false,
      status: 503,
      code: "registry_unavailable",
      message: "The instance registry is not available.",
    };
  }
  const slug = instanceSlugFromHost(input.hostHeader ?? "", input.baseDomain);
  if (!slug) {
    return {
      ok: false,
      status: 404,
      code: "unknown_host",
      message: "This host is not a Dash Cloud instance.",
    };
  }
  const hostname = instanceHostname(slug, input.baseDomain);
  if (!hostname) {
    return {
      ok: false,
      status: 404,
      code: "unknown_host",
      message: "This host is not a Dash Cloud instance.",
    };
  }
  let instanceId: string | undefined;
  try {
    instanceId = await input.lookup(hostname);
  } catch {
    return {
      ok: false,
      status: 503,
      code: "registry_unavailable",
      message: "The instance registry is not available.",
    };
  }
  if (!instanceId) {
    return {
      ok: false,
      status: 404,
      code: "unknown_host",
      message: "This host is not a Dash Cloud instance.",
    };
  }
  return { ok: true, instanceId };
}
