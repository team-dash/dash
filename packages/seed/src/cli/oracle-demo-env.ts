import type { OracleConnectionConfig } from "@dash/core";
import { oracleSession } from "@dash/adapter-oracle";

/** Connection values for the hosted Oracle demo. Secrets stay out of the log. */
export interface OracleDemoSettings {
  host: string;
  port: number;
  service: string;
  user: string;
  password: string;
  walletPem: string;
  walletPassword: string;
}

export type DemoEnv = Record<string, string | undefined>;

const REQUIRED = [
  "ORACLE_DEMO_HOST",
  "ORACLE_DEMO_SERVICE_NAME",
  "ORACLE_DEMO_USER",
  "ORACLE_DEMO_PASSWORD",
  "ORACLE_DEMO_WALLET_PEM",
  "ORACLE_DEMO_WALLET_PASSWORD",
] as const;

const TRIMMED = new Set(["ORACLE_DEMO_HOST", "ORACLE_DEMO_SERVICE_NAME", "ORACLE_DEMO_USER", "ORACLE_DEMO_WALLET_PEM"]);

export class OracleDemoConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OracleDemoConfigError";
  }
}

function present(value: string | undefined, trim: boolean): boolean {
  if (value === undefined) return false;
  return (trim ? value.trim() : value).length > 0;
}

/** Names of the required variables that are absent or blank. */
export function missingOracleDemoEnv(env: DemoEnv): string[] {
  return REQUIRED.filter((name) => !present(env[name], TRIMMED.has(name)));
}

export function oracleDemoEnvMessage(missing: readonly string[]): string {
  if (missing.length === 0) {
    return "Set ORACLE_DEMO_HOST, ORACLE_DEMO_SERVICE_NAME, ORACLE_DEMO_USER, ORACLE_DEMO_PASSWORD, ORACLE_DEMO_WALLET_PEM, and ORACLE_DEMO_WALLET_PASSWORD.";
  }
  if (missing.length === 1) return `Set ${missing[0]}.`;
  if (missing.length === 2) return `Set ${missing[0]} and ${missing[1]}.`;
  const head = missing.slice(0, -1).join(", ");
  return `Set ${head}, and ${missing[missing.length - 1]}.`;
}

/** Remove a secret from text. A short value stays, so the function does not hide a common word. */
export function redactSecrets(message: string, secrets: readonly string[]): string {
  const unique = [...new Set(secrets.filter((secret) => secret.length >= 3))];
  unique.sort((left, right) => right.length - left.length);
  let text = message;
  for (const secret of unique) {
    text = text.split(secret).join("[redacted]");
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret && encoded.length >= 3) text = text.split(encoded).join("[redacted]");
  }
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^@\s/]+@/gi, "$1");
}

function pemSecrets(pem: string): string[] {
  const secrets = [pem, pem.replace(/\s+/g, "")];
  for (const line of pem.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length >= 8) secrets.push(trimmed);
  }
  return secrets;
}

/**
 * Read the demo connection from the environment.
 * You can omit `ORACLE_DEMO_PORT`. The default port is 1522.
 */
export function readOracleDemoConfig(env: DemoEnv): OracleDemoSettings {
  const missing = missingOracleDemoEnv(env);
  if (missing.length > 0) throw new OracleDemoConfigError(oracleDemoEnvMessage(missing));
  const host = env.ORACLE_DEMO_HOST!.trim();
  const service = env.ORACLE_DEMO_SERVICE_NAME!.trim();
  const user = env.ORACLE_DEMO_USER!.trim();
  const password = env.ORACLE_DEMO_PASSWORD!;
  const walletPem = env.ORACLE_DEMO_WALLET_PEM!.trim();
  const walletPassword = env.ORACLE_DEMO_WALLET_PASSWORD!;
  const portText = env.ORACLE_DEMO_PORT?.trim() ?? "";
  const port = portText.length > 0 ? Number(portText) : undefined;
  try {
    const session = oracleSession({
      kind: "oracle",
      host,
      database: service,
      user,
      password,
      ssl: true,
      walletPem,
      walletPassword,
      ...(port !== undefined ? { port } : {}),
    });
    return {
      host: session.host,
      port: session.port,
      service: session.service ?? service,
      user: session.user,
      password: session.password,
      walletPem: session.walletPem ?? walletPem,
      walletPassword: session.walletPassword ?? walletPassword,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Oracle connection is invalid";
    throw new OracleDemoConfigError(redactSecrets(message, demoSecrets(env)));
  }
}

/** Writer config. Thin mode receives the PEM text as walletContent. */
export function demoWriterConfig(settings: OracleDemoSettings): OracleConnectionConfig {
  return {
    kind: "oracle",
    host: settings.host,
    port: settings.port,
    database: settings.service,
    user: settings.user,
    password: settings.password,
    ssl: true,
    walletPem: settings.walletPem,
    walletPassword: settings.walletPassword,
  };
}

export function demoSecrets(env: DemoEnv, settings?: OracleDemoSettings): string[] {
  const password = env.ORACLE_DEMO_PASSWORD ?? settings?.password ?? "";
  const walletPassword = env.ORACLE_DEMO_WALLET_PASSWORD ?? settings?.walletPassword ?? "";
  const pem = env.ORACLE_DEMO_WALLET_PEM ?? settings?.walletPem ?? "";
  return [password, walletPassword, ...pemSecrets(pem), ...pemSecrets(settings?.walletPem ?? "")];
}
