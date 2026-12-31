import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { traceCouchbase, traceRuntimePackage } from "./trace-couchbase.mjs";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";

const root = dirname(fileURLToPath(import.meta.url));
const mergeRequire = createRequire(resolve(root, "../merge/package.json"));

const NATIVE_PACKAGES = ["@sap/hana-client", "couchbase", "ibm_db", "@duckdb/node-api"];

export default defineConfig({
  envDir: resolve(root, "../.."),
  server: {
    port: 3000,
    host: "0.0.0.0",
  },
  resolve: {
    tsconfigPaths: true,
  },
  // The development server cannot put a native binary in its dependency bundle.
  optimizeDeps: { exclude: NATIVE_PACKAGES },
  environments: {
    ssr: { optimizeDeps: { exclude: NATIVE_PACKAGES } },
    nitro: { optimizeDeps: { exclude: NATIVE_PACKAGES } },
  },
  // Keep native drivers out of the bundle so each one finds its own files.
  ssr: {
    external: NATIVE_PACKAGES,
  },
  plugins: [
    tailwindcss(),
    tanstackStart({
      srcDirectory: "src",
    }),
    viteReact(),
    nitro({
      // Close database clients on SIGTERM so the process exits after the listener stops.
      plugins: [
        "./src/server/plugins/tenancy.ts",
        "./src/server/plugins/shutdown.ts",
        "./src/server/plugins/demo-refresh-execution.ts",
        "./src/server/plugins/refresh-scan.ts",
      ],
      // Leave ibm_db external. A bundle cannot find odbc_bindings.node.
      rollupConfig: {
        external: ["ibm_db", "@duckdb/node-api"],
      },
      // Copy the SAP HANA driver and its native binary into the server output.
      traceDeps: ["@sap/hana-client"],
      hooks: {
        async compiled(nitro) {
          await traceCouchbase(nitro.options.output.serverDir);
          // DuckDB is a native module. The server output must contain the binary.
          await traceRuntimePackage(nitro.options.output.serverDir, "@duckdb/node-api", mergeRequire);
        },
      },
    }),
  ],
});
