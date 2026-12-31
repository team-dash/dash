import net from "node:net";

/** A System Admin can open a part of these ranges. The other private ranges stay closed for each organization. */
const PRIVATE_NETWORKS = ["10.0.0.0/8", "100.64.0.0/10", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7"];

/** The metadata services of cloud platforms in the ranges above. They give credentials of the server. */
const METADATA = blockList(["100.100.100.200/32", "fd00:ec2::/32", "fd20:ce::/32"]);

function split(range: string): { address: string; prefix: number; family: "ipv4" | "ipv6" } | undefined {
  const [address = "", bits = "", extra] = range.split("/");
  const version = net.isIP(address);
  const prefix = Number(bits);
  if (version === 0 || extra !== undefined || !/^\d{1,3}$/.test(bits) || prefix > (version === 6 ? 128 : 32)) {
    return undefined;
  }
  return { address, prefix, family: version === 6 ? "ipv6" : "ipv4" };
}

function blockList(ranges: readonly string[]): net.BlockList {
  const list = new net.BlockList();
  for (const range of ranges) {
    const part = split(range);
    if (part) list.addSubnet(part.address, part.prefix, part.family);
  }
  return list;
}

/** True when a System Admin can give this range to an organization. */
export function isPrivateRange(range: string): boolean {
  const part = split(range);
  if (!part) return false;
  return PRIVATE_NETWORKS.some((network) => {
    const outer = split(network)!;
    return outer.family === part.family && part.prefix >= outer.prefix && blockList([network]).check(part.address, part.family);
  });
}

/** True when the address is in a range that a System Admin opened for this organization. */
export function inPrivateRanges(ranges: readonly string[] | undefined, ip: string, family: "ipv4" | "ipv6"): boolean {
  if (!ranges || ranges.length === 0 || METADATA.check(ip, family)) return false;
  return blockList(ranges.filter(isPrivateRange)).check(ip, family);
}
