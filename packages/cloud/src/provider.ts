import type { ComputeSize } from "./types.ts";

export type ComputeSpec = {
  size: ComputeSize;
  image: string;
};

export type ComputeHealth = {
  ok: boolean;
};

/**
 * Compute provider for one instance.
 * The registry stores size and image.
 * A provider must not require a vendor name in the registry contract.
 */
export interface ComputeProvider {
  readonly name: "cloudflare-containers" | "memory";
  start(instanceId: string, spec: ComputeSpec): Promise<void>;
  stop(instanceId: string): Promise<void>;
  health(instanceId: string): Promise<ComputeHealth>;
  wake(instanceId: string): Promise<void>;
  /**
   * Apply a size and image, then start the instance.
   * A provider that cannot select size or image for one instance still records the request.
   */
  applySpec(instanceId: string, spec: ComputeSpec): Promise<void>;
}
