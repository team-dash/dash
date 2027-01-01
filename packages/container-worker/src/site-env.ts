import { mongoUriDisablesTlsVerification } from "@dash/core";
import { CONTAINER_PORT } from "./container-env.ts";
import { type ContainerStop, type LogLine, containerStopLog } from "./logs.ts";

function trimmed(value: string | undefined): string | undefined {
  const text = value?.trim();
  return text ? text : undefined;
}

/**
 * Environment passed into the website container on start.
 * Each value is a Worker secret. The marketing pages work without them,
 * so a missing secret does not block the request.
 */
export function siteContainerEnv(env: {
  DASH_CLOUD_MONGODB_URI?: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  /** The old name of `EMAIL_FROM`. */
  AUTH_EMAIL_FROM?: string;
  AUTH_PASSWORDLESS?: string;
  BETTER_AUTH_SECRET?: string;
  DASH_CLOUD_INSTANCES?: string;
  DASH_CLOUD_BASE_DOMAIN?: string;
  DASH_CLOUD_GATEWAY?: string;
  DASH_CLOUD_GATEWAY_SECRET?: string;
}): Record<string, string> {
  const mongoUri = trimmed(env.DASH_CLOUD_MONGODB_URI);
  if (mongoUri && mongoUriDisablesTlsVerification(mongoUri)) {
    throw new Error("DASH_CLOUD_MONGODB_URI cannot disable TLS verification");
  }
  const resendKey = trimmed(env.RESEND_API_KEY);
  const emailFrom = trimmed(env.EMAIL_FROM) ?? trimmed(env.AUTH_EMAIL_FROM);
  const authSecret = trimmed(env.BETTER_AUTH_SECRET);
  const passwordless = trimmed(env.AUTH_PASSWORDLESS)?.toLowerCase() === "true";
  return {
    NODE_ENV: "production",
    HOSTNAME: "0.0.0.0",
    PORT: String(CONTAINER_PORT),
    ...(mongoUri ? { DASH_CLOUD_MONGODB_URI: mongoUri } : {}),
    ...(resendKey ? { RESEND_API_KEY: resendKey } : {}),
    ...(emailFrom ? { EMAIL_FROM: emailFrom } : {}),
    ...(authSecret ? { BETTER_AUTH_SECRET: authSecret } : {}),
    ...(passwordless ? { AUTH_PASSWORDLESS: "true" } : {}),
    ...((env.DASH_CLOUD_INSTANCES ?? "").trim().toLowerCase() === "true"
      ? { DASH_CLOUD_INSTANCES: "true" }
      : {}),
    ...(env.DASH_CLOUD_BASE_DOMAIN?.trim()
      ? { DASH_CLOUD_BASE_DOMAIN: env.DASH_CLOUD_BASE_DOMAIN.trim() }
      : {}),
    ...((env.DASH_CLOUD_GATEWAY ?? "").trim().toLowerCase() === "true"
      ? { DASH_CLOUD_GATEWAY: "true" }
      : {}),
    ...(env.DASH_CLOUD_GATEWAY_SECRET?.trim()
      ? { DASH_CLOUD_GATEWAY_SECRET: env.DASH_CLOUD_GATEWAY_SECRET.trim() }
      : {}),
  };
}

/**
 * The development website is a copy of the public website.
 * This header tells search engines not to index the copy.
 */
export function withNoIndex(response: Response): Response {
  const copy = new Response(response.body, response);
  copy.headers.set("X-Robots-Tag", "noindex, nofollow");
  return copy;
}

/** Exit code of the Next.js server after SIGTERM (128 + 15). */
const SIGTERM_EXIT_CODE = 143;

/**
 * Cloudflare sends SIGTERM when the instance sleeps and when a new image rolls out.
 * Next.js then exits with code 143. That exit is a normal stop, not a crash.
 */
export function siteStopLog(stop: ContainerStop): LogLine {
  if (stop.exitCode === SIGTERM_EXIT_CODE) {
    return {
      level: "log",
      entry: { message: "container stopped", exitCode: stop.exitCode, reason: stop.reason },
    };
  }
  return containerStopLog(stop);
}
