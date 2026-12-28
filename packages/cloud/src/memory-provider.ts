import type { ComputeHealth, ComputeProvider, ComputeSpec } from "./provider.ts";

type MemoryState = {
  spec: ComputeSpec;
  running: boolean;
};

/** In-memory provider for tests and local runs. */
export class MemoryComputeProvider implements ComputeProvider {
  readonly name = "memory" as const;
  readonly instances = new Map<string, MemoryState>();
  failHealth = false;

  async start(instanceId: string, spec: ComputeSpec): Promise<void> {
    this.instances.set(instanceId, { spec, running: true });
  }

  async stop(instanceId: string): Promise<void> {
    const current = this.instances.get(instanceId);
    if (current) current.running = false;
  }

  async health(instanceId: string): Promise<ComputeHealth> {
    const current = this.instances.get(instanceId);
    return { ok: Boolean(current?.running) && !this.failHealth };
  }

  async wake(instanceId: string): Promise<void> {
    const current = this.instances.get(instanceId);
    if (!current) {
      throw new Error("The instance is not started.");
    }
    current.running = true;
  }

  async applySpec(instanceId: string, spec: ComputeSpec): Promise<void> {
    await this.stop(instanceId);
    await this.start(instanceId, spec);
  }
}
