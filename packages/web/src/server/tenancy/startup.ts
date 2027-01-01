import { SETUP_TOKEN_LENGTH } from "../system/setup.ts";
import { emailProblems } from "../email.ts";
import { assertScheduler } from "../scheduler.ts";
import { installEgressGuard } from "./egress.ts";

function isOn(value: string | undefined): boolean {
  return ["1", "true"].includes((value ?? "").trim().toLowerCase());
}

/** Return each problem with the configuration. */
export function configurationProblems(env: NodeJS.ProcessEnv = process.env, args: readonly string[] = process.execArgv) {
  const problems = emailProblems(env);
  // Behind a proxy, all people have one address. One of them could then use up the sign-in limit for all.
  if (env.NODE_ENV === "production" && !["true", "false"].includes(env.DASH_TRUST_PROXY?.trim().toLowerCase() ?? "")) {
    problems.push("Set DASH_TRUST_PROXY to true if a proxy sends all requests, or to false if there is no proxy.");
  }
  const setupToken = env.SETUP_TOKEN?.trim();
  if (setupToken && setupToken.length < SETUP_TOKEN_LENGTH) {
    problems.push(`SETUP_TOKEN must have ${SETUP_TOKEN_LENGTH} characters or more.`);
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
  const problems = configurationProblems();
  if (problems.length > 0) throw new Error(`Dash cannot start. ${problems.join(" ")}`);
  installEgressGuard();
}
