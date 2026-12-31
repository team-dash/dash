import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: { alias: { "~": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // The suite covers an install with one organization. A multi-tenant test turns the flag on itself.
    env: { DASH_MULTI_TENANCY: "false" },
  },
});
