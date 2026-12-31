/** Port the Nitro server listens on inside the container. */
export const CONTAINER_PORT = 3000;

/** One named instance so every request reaches the same dev container while it is awake. */
export const DEV_INSTANCE = "dev";

/**
 * Header `@cloudflare/containers` `switchPort` sets. Pinning it here keeps the
 * helper importable from Node tests; the package entry also loads `cloudflare:workers`.
 */
const CONTAINER_PORT_HEADER = "cf-container-target-port";

/**
 * Force the container port so a client cannot choose a different one.
 * The container receives the request over plain http. Send the public scheme
 * and host, so that the server can write the URLs that clients use, for
 * example in the OAuth metadata. Replace a value that the client sent.
 */
export function forwardToContainer(request: Request): Request {
  const url = new URL(request.url);
  const headers = new Headers(request.headers);
  headers.set(CONTAINER_PORT_HEADER, String(CONTAINER_PORT));
  headers.set("x-forwarded-proto", url.protocol.slice(0, -1));
  headers.set("x-forwarded-host", url.host);
  // The server limits sign-in attempts by client address.
  return pinClientAddress(new Request(request, { headers }));
}

const CLIENT_ADDRESS_MAX = 64;

/**
 * Pins the Cloudflare client address on a container request.
 * A client can set `x-forwarded-for` and `x-real-ip`. Drop those values.
 * Keep `cf-connecting-ip` only when Cloudflare set it on the Worker request.
 */
export function pinClientAddress(request: Request): Request {
  const headers = new Headers(request.headers);
  const connecting = request.headers.get("cf-connecting-ip")?.trim() ?? "";
  headers.delete("x-real-ip");
  if (connecting.length > 0 && connecting.length <= CLIENT_ADDRESS_MAX) {
    headers.set("cf-connecting-ip", connecting);
    headers.set("x-forwarded-for", connecting);
  } else {
    headers.delete("cf-connecting-ip");
    headers.delete("x-forwarded-for");
  }
  return new Request(request, { headers });
}

const PLACEHOLDER_SECRET = "change-me-in-production";

export function secretConfigured(secret: string | undefined): boolean {
  const value = secret?.trim();
  return Boolean(value && value !== PLACEHOLDER_SECRET);
}

/** True when the value is a mongodb:// or mongodb+srv:// connection string. */
export function mongoUriConfigured(uri: string | undefined): boolean {
  const value = uri?.trim();
  return Boolean(value && /^mongodb(?:\+srv)?:\/\/\S+$/i.test(value));
}

/**
 * Reason the dev host must refuse the request, or undefined when the container
 * can start. Each value is a Worker secret copied into the container.
 */
export function containerBlockedReason(env: {
  DASH_SECRET?: string;
  MONGODB_URI?: string;
  DASH_MULTI_TENANCY?: string;
  RESEND_API_KEY?: string;
  AUTH_EMAIL_FROM?: string;
  DASH_CLOUD_GATEWAY?: string;
}): string | undefined {
  if (!secretConfigured(env.DASH_SECRET)) {
    return "DASH_SECRET is not configured";
  }
  if (!mongoUriConfigured(env.MONGODB_URI)) {
    return "MONGODB_URI is not configured";
  }
  // Without these values the server stops at each start, and the log is the only place with the reason.
  if (env.DASH_MULTI_TENANCY?.trim().toLowerCase() === "true") {
    if (env.DASH_CLOUD_GATEWAY?.trim().toLowerCase() === "true") {
      return "DASH_CLOUD_GATEWAY needs DASH_MULTI_TENANCY=false";
    }
    if (!env.RESEND_API_KEY?.trim()) return "RESEND_API_KEY is not configured";
    if (!env.AUTH_EMAIL_FROM?.trim()) return "AUTH_EMAIL_FROM is not configured";
  }
  return undefined;
}

/** The server checks these values itself. An empty one is the same as no value. */
const COPIED = [
  "DASH_MULTI_TENANCY",
  "DASH_PUBLIC_URL",
  "DASH_TRUST_PROXY",
  "DASH_DATA_MONGODB_URI",
  "DASH_EMAIL_VERIFICATION",
  "RESEND_API_KEY",
  "AUTH_EMAIL_FROM",
  "DASH_OPERATOR_INVITE_HASH",
  "DASH_OPERATOR_INVITE_EXPIRES_AT",
  "DASH_SCHEDULER",
  "DASH_SCHEDULER_SECRET",
] as const;

export type CopiedEnv = Partial<Record<(typeof COPIED)[number], string>>;

/**
 * Environment passed into the container on start.
 * Sample data stays off unless the Worker var is the string "true".
 */
export function containerEnv(env: CopiedEnv & {
  DASH_SECRET?: string;
  DEMO_ENVIRONMENT?: string;
  DASH_REFRESH_EXECUTION?: string;
  MONGODB_URI?: string;
  DASH_CLOUD_GATEWAY?: string;
  DASH_CLOUD_GATEWAY_SECRET?: string;
}): Record<string, string> {
  const demoEnvironment = env.DEMO_ENVIRONMENT?.trim().toLowerCase() === "true";
  const mongoUri = env.MONGODB_URI?.trim();
  const refreshExecution = env.DASH_REFRESH_EXECUTION;
  return {
    NODE_ENV: "production",
    HOST: "0.0.0.0",
    PORT: String(CONTAINER_PORT),
    NITRO_HOST: "0.0.0.0",
    NITRO_PORT: String(CONTAINER_PORT),
    ...(env.DASH_SECRET !== undefined ? { DASH_SECRET: env.DASH_SECRET } : {}),
    ...(mongoUri ? { MONGODB_URI: mongoUri } : {}),
    DEMO_ENVIRONMENT: demoEnvironment ? "true" : "false",
    ...(refreshExecution === "1" || refreshExecution === "true"
      ? { DASH_REFRESH_EXECUTION: refreshExecution }
      : {}),
    ...((env.DASH_CLOUD_GATEWAY ?? "").trim().toLowerCase() === "true"
      ? { DASH_CLOUD_GATEWAY: "true" }
      : {}),
    ...(env.DASH_CLOUD_GATEWAY_SECRET?.trim()
      ? { DASH_CLOUD_GATEWAY_SECRET: env.DASH_CLOUD_GATEWAY_SECRET.trim() }
      : {}),
    ...Object.fromEntries(COPIED.flatMap((name) => (env[name]?.trim() ? [[name, env[name].trim()]] : []))),
  };
}
