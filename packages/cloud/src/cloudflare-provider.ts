import type { ComputeHealth, ComputeProvider, ComputeSpec } from "./provider.ts";

/**
 * Runtime that addresses the container application that is already deployed.
 * Phase 1 does not add a Cloudflare binding.
 * The current application keeps one image and one size.
 */
export type DeployedContainerRuntime = {
  start(instanceId: string): Promise<void>;
  stop(instanceId: string): Promise<void>;
  health(instanceId: string): Promise<boolean>;
};

/**
 * Cloudflare Containers provider.
 * It reuses the deployed application.
 * It records the requested size and image on the caller side.
 * It does not change the deployed image or size.
 */
export class CloudflareContainersProvider implements ComputeProvider {
  readonly name = "cloudflare-containers" as const;

  constructor(private readonly runtime: DeployedContainerRuntime) {}

  async start(instanceId: string, _spec: ComputeSpec): Promise<void> {
    await this.runtime.start(instanceId);
  }

  async stop(instanceId: string): Promise<void> {
    await this.runtime.stop(instanceId);
  }

  async health(instanceId: string): Promise<ComputeHealth> {
    return { ok: await this.runtime.health(instanceId) };
  }

  async wake(instanceId: string): Promise<void> {
    await this.runtime.start(instanceId);
  }

  async applySpec(instanceId: string, _spec: ComputeSpec): Promise<void> {
    // Per-instance image and size selection is beta on Cloudflare.
    // This provider records the request on the caller side and restarts the deployed application.
    await this.runtime.stop(instanceId);
    await this.runtime.start(instanceId);
  }
}

/** Runtime that records names for the already deployed application. */
export class RecordedContainerRuntime implements DeployedContainerRuntime {
  readonly started = new Set<string>();

  async start(instanceId: string): Promise<void> {
    this.started.add(instanceId);
  }

  async stop(instanceId: string): Promise<void> {
    this.started.delete(instanceId);
  }

  async health(instanceId: string): Promise<boolean> {
    return this.started.has(instanceId);
  }
}
