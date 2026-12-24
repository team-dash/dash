import { afterEach, describe, expect, it } from "vitest";
import { adapterCacheKey, closeAdapters, getAdapter } from "./registry.ts";

const config = {
  kind: "postgres" as const,
  host: "127.0.0.1",
  port: 54329,
  database: "dash",
  user: "dash",
  password: "dash",
};

describe("adapter cache key", () => {
  afterEach(async () => {
    await closeAdapters();
  });

  it("keeps a separate connection for each workspace", () => {
    const left = getAdapter("workspace-a", "source-1", config);
    const right = getAdapter("workspace-b", "source-1", config);
    const again = getAdapter("workspace-a", "source-1", config);
    expect(left).toBe(again);
    expect(right).not.toBe(left);
    expect(adapterCacheKey("workspace-a", "source-1")).not.toBe(adapterCacheKey("workspace-b", "source-1"));
  });

  it("does not treat a workspace id as part of the source id", () => {
    expect(adapterCacheKey("ab", "c")).not.toBe(adapterCacheKey("a", "bc"));
  });
});
