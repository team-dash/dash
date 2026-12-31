import { isIPv6 } from "node:net";
import { trustsProxy } from "./env.ts";

/** The first 64 bits of an IPv6 address. One home or one server usually has all of that range. */
function ipv6Network(address: string): string {
  const [head = "", tail] = address.split("::");
  const left = head.split(":").filter(Boolean);
  const right = (tail ?? "").split(":").filter(Boolean);
  const zeros = tail === undefined ? [] : Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0");
  return [...left, ...zeros, ...right].slice(0, 4).join(":");
}

/**
 * The network address of the caller, as a key for a limit. Behind a trusted
 * proxy this is the last forwarded address, because the caller can write the
 * others. Without one it is the address of the connection.
 */
export function clientAddress(request: Request): string {
  const forwarded = trustsProxy() ? request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() : undefined;
  const address = (forwarded || (request as Request & { ip?: string }).ip || "unknown").toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address)?.[1];
  if (mapped) return mapped;
  return isIPv6(address) ? ipv6Network(address) : address;
}
