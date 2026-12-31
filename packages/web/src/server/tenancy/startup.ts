import { cloudGatewayEnabled, managedInstanceEnabled } from "@dash/cloud";
import { emailProblems } from "../email.ts";
import { emailVerificationEnabled, multiTenancyEnabled } from "../env.ts";
import { assertScheduler } from "../scheduler.ts";
import { installEgressGuard } from "./egress.ts";

function isOn(value: string | undefined): boolean {
  return ["1", "true"].includes((value ?? "").trim().toLowerCase());
}

/** Return each problem with the multi-tenant configuration. */
export function multiTenancyProblems(env: NodeJS.ProcessEnv = process.env, args: readonly string[] = process.execArgv) {
  const problems = emailProblems(env);
  if (env.DASH_EMAIL_VERIFICATION?.trim().toLowerCase() === "false") {
    problems.push("Remove DASH_EMAIL_VERIFICATION=false. Multi-tenancy always confirms email addresses.");
  }
  if (managedInstanceEnabled(env.DASH_CLOUD_MANAGED) || cloudGatewayEnabled(env.DASH_CLOUD_GATEWAY)) {
    problems.push("DASH_CLOUD_MANAGED and DASH_CLOUD_GATEWAY need DASH_MULTI_TENANCY=false.");
  }
  // Behind a proxy, all people have one address. One of them could then use up the sign-in limit for all.
  if (env.NODE_ENV === "production" && !["true", "false"].includes(env.DASH_TRUST_PROXY?.trim().toLowerCase() ?? "")) {
    problems.push("Set DASH_TRUST_PROXY to true if a proxy sends all requests, or to false if there is no proxy.");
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
  assertScheduler();
  if (!multiTenancyEnabled()) {
    const problems = emailVerificationEnabled() ? emailProblems() : [];
    if (problems.length > 0) throw new Error(`Email verification cannot start. ${problems.join(" ")}`);
    return;
  }
  const problems = multiTenancyProblems();
  if (problems.length > 0) {
    throw new Error(`Multi-tenancy cannot start. ${problems.join(" ")} Or set DASH_MULTI_TENANCY=false.`);
  }
  installEgressGuard();
}
