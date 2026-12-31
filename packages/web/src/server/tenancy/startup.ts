import { cloudGatewayEnabled, managedInstanceEnabled } from "@dash/cloud";
import { multiTenancyEnabled } from "../env.ts";
import { installEgressGuard } from "./egress.ts";

function isOn(value: string | undefined): boolean {
  return ["1", "true"].includes((value ?? "").trim().toLowerCase());
}

/** Return each problem with the multi-tenant configuration. */
export function multiTenancyProblems(env: NodeJS.ProcessEnv = process.env, args: readonly string[] = process.execArgv) {
  const problems: string[] = [];
  if (env.NODE_ENV === "production") {
    const url = env.DASH_PUBLIC_URL?.trim() ?? "";
    if (!URL.canParse(url) || new URL(url).protocol !== "https:") {
      problems.push("Set DASH_PUBLIC_URL to the https address of this server.");
    }
  }
  if (managedInstanceEnabled(env.DASH_CLOUD_MANAGED) || cloudGatewayEnabled(env.DASH_CLOUD_GATEWAY)) {
    problems.push("DASH_CLOUD_MANAGED and DASH_CLOUD_GATEWAY need DASH_MULTI_TENANCY=false.");
  }
  if (env.PGPASSWORD || env.PGPASSFILE) {
    problems.push("Remove PGPASSWORD and PGPASSFILE. The PostgreSQL driver sends that password to each server.");
  }
  // Behind this proxy setting, the connection guard sees only the proxy.
  const options = [...args, ...(env.NODE_OPTIONS ?? "").split(/\s+/)];
  if (isOn(env.NODE_USE_ENV_PROXY) || options.includes("--use-env-proxy")) {
    problems.push("Remove NODE_USE_ENV_PROXY and --use-env-proxy. They hide the target from the connection guard.");
  }
  return problems;
}

/** Check the configuration and start the connection guard. Run this before the first request. */
export function startTenancy(): void {
  if (!multiTenancyEnabled()) return;
  const problems = multiTenancyProblems();
  if (problems.length > 0) {
    throw new Error(`Multi-tenancy cannot start. ${problems.join(" ")} Or set DASH_MULTI_TENANCY=false.`);
  }
  installEgressGuard();
}
