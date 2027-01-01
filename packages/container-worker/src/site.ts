import { Container, getContainer, type StopParams } from "@cloudflare/containers";
import {
  CONTAINER_PORT,
  DEV_INSTANCE,
  forwardToContainer,
  pinClientAddress,
} from "./container-env.ts";
import { containerStartLog, writeLog } from "./logs.ts";
import { siteContainerEnv, siteStopLog, withNoIndex } from "./site-env.ts";

export interface Env {
  SITE_CONTAINER: DurableObjectNamespace<SiteContainer>;
  DASH_CLOUD_MONGODB_URI?: string;
  /** Worker secret. The sign-in email fails at send time when this is absent. */
  RESEND_API_KEY?: string;
  /** Worker secret. The From address for a sign-in email. */
  EMAIL_FROM?: string;
  /** The old name of `EMAIL_FROM`. A Worker can still have this secret. */
  AUTH_EMAIL_FROM?: string;
  /** Worker secret. Set the value to `true` to show the sign-in link. */
  AUTH_PASSWORDLESS?: string;
  /** Worker secret. Better Auth signs its short-lived session with this value. */
  BETTER_AUTH_SECRET?: string;
  DASH_CLOUD_INSTANCES?: string;
  DASH_CLOUD_BASE_DOMAIN?: string;
  DASH_CLOUD_GATEWAY?: string;
  DASH_CLOUD_GATEWAY_SECRET?: string;
}

/** Runs the Next.js server of `@dash/site`. See ADR 0013. */
export class SiteContainer extends Container<Env> {
  override defaultPort = CONTAINER_PORT;
  override sleepAfter = "1h";

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    super(ctx, env);
    this.envVars = siteContainerEnv(env);
  }

  override onStart(): void {
    writeLog(containerStartLog());
  }

  override onStop(params: StopParams): void {
    writeLog(siteStopLog(params));
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const response = await getContainer(env.SITE_CONTAINER, DEV_INSTANCE).fetch(
      pinClientAddress(forwardToContainer(request)),
    );
    return withNoIndex(response);
  },
};
