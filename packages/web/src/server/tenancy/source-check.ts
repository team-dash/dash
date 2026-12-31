import dns from "node:dns/promises";
import { isIP } from "node:net";
import type { ConnectionConfig } from "@dash/core";
import { dataSources } from "../db.ts";
import { connectionProblem } from "./connections.ts";
import { sourceCipher } from "./data-key.ts";
import { onPrivateNetwork } from "./egress.ts";

/** A data source that does not work after an install moves to multi-tenant mode. */
export interface AffectedSource {
  id: string;
  name: string;
  kind: string;
  reason: string;
}

const HOST_FIELDS = new Set(["host", "node", "url", "endpoint", "apiEndpoint", "connectionString"]);

/** Each host in a URL, in a list such as `one:1,two:2`, or in one field. */
function hostsIn(value: string): string[] {
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(value)?.[1] ?? value;
  const pairs = /(?:^|;)\s*(?:host(?:name)?|server(?:node)?)\s*=\s*([^;]+)/i.exec(value)?.[1];
  return (pairs ?? authority.slice(authority.lastIndexOf("@") + 1))
    .split(",")
    .map((part) => /^\[([^\]]+)\]/.exec(part.trim())?.[1] ?? part.trim().replace(/:\d+$/, ""))
    .filter((host) => isIP(host) !== 0 || /^[a-z0-9_.-]+$/i.test(host));
}

async function hostsOf(config: ConnectionConfig): Promise<string[]> {
  const values = Object.entries(config).flatMap(([name, value]) =>
    HOST_FIELDS.has(name) && typeof value === "string" ? [value] : [],
  );
  const hosts = values.flatMap(hostsIn);
  if (!values.some((value) => value.startsWith("mongodb+srv://"))) return hosts;
  // The name in this format is not a server. DNS gives the servers.
  const servers = await Promise.all(hosts.map((host) => dns.resolveSrv(`_mongodb._tcp.${host}`)));
  return servers.flat().map((server) => server.name);
}

async function reasonFor(config: ConnectionConfig): Promise<string | undefined> {
  const problem = connectionProblem(config);
  if (problem) return problem;
  for (const host of await hostsOf(config)) {
    const found = await dns.lookup(host, { all: true }).catch(() => undefined);
    if (!found) return `This computer cannot find ${host}. Check it by hand.`;
    const closed = found.find(({ address }) => onPrivateNetwork(address));
    if (closed) return `${host} has the private address ${closed.address}. An operator must open its network.`;
  }
  return undefined;
}

/** List the sources of the current organization that the connection rules stop. This function opens no source. */
export async function affectedSources(): Promise<AffectedSource[]> {
  const cipher = await sourceCipher();
  const affected: AffectedSource[] = [];
  for (const row of await (await dataSources()).find().sort({ name: 1 }).toArray()) {
    let reason: string | undefined;
    try {
      reason = await reasonFor(cipher.decrypt<ConnectionConfig>(row._id, row.configEncrypted));
    } catch {
      reason = "Dash cannot check the saved connection settings.";
    }
    if (reason) affected.push({ id: row._id, name: row.name, kind: row.kind, reason });
  }
  return affected;
}
