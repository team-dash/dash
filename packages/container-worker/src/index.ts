import { Container, getContainer, type StopParams } from "@cloudflare/containers";
import {
  CONTAINER_PORT,
  DEV_INSTANCE,
  containerBlockedReason,
  containerEnv,
  forwardToContainer,
  type CopiedEnv,
} from "./container-env.ts";
import {
  containerStartLog,
  containerStopLog,
  requestBlockedLog,
  writeLog,
} from "./logs.ts";
import { routeContainerInstance } from "./route-instance.ts";

export interface Env extends CopiedEnv {
  DASH_CONTAINER: DurableObjectNamespace<DashContainer>;
  DASH_SECRET?: string;
  DEMO_ENVIRONMENT?: string;
  DASH_REFRESH_EXECUTION?: string;
  MONGODB_URI?: string;
  DASH_CLOUD_INSTANCES?: string;
  DASH_CLOUD_BASE_DOMAIN?: string;
  CLOUD_REGISTRY_ORIGIN?: string;
  DASH_CLOUD_GATEWAY?: string;
  DASH_CLOUD_GATEWAY_SECRET?: string;
}

export class DashContainer extends Container<Env> {
  override defaultPort = CONTAINER_PORT;
  override sleepAfter = "1h";

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    super(ctx, env);
    this.envVars = containerEnv(env);
  }

  override onStart(): void {
    writeLog(containerStartLog());
  }

  override onStop(params: StopParams): void {
    writeLog(containerStopLog(params));
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const blocked = containerBlockedReason(env);
    if (blocked) {
      writeLog(requestBlockedLog(blocked));
      return new Response(blocked, { status: 500 });
    }
    const routed = await routeContainerInstance(request.headers.get("host") ?? undefined, env);
    if (!routed.ok) {
      return new Response(routed.message, { status: routed.status });
    }
    return getContainer(env.DASH_CONTAINER, routed.instanceId).fetch(forwardToContainer(request));
  },
};
