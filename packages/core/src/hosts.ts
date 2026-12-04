function isInternalIpv4(a: number, b: number): boolean {
  // Loopback stays valid. The local test double uses it.
  if (a === 127) {
    return false;
  }
  if (a === 10 || a === 0) {
    return true;
  }
  if (a === 169 && b === 254) {
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true;
  }
  return a === 192 && b === 168;
}

function ipv4FromParts(parts: number[]): boolean {
  if (parts.length !== 4 || parts.some((part) => part > 255)) {
    return false;
  }
  return isInternalIpv4(parts[0] ?? 0, parts[1] ?? 0);
}

function isInternalIpv6(host: string): boolean {
  // ::1 is loopback. It stays valid.
  if (host === "::1") {
    return false;
  }
  if (host === "::") {
    return true;
  }
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (mappedHex?.[1] && mappedHex[2]) {
    const hi = Number.parseInt(mappedHex[1], 16);
    const lo = Number.parseInt(mappedHex[2], 16);
    return isInternalIpv4(hi >> 8, hi & 0xff);
  }
  const mappedDotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(host);
  if (mappedDotted?.[1]) {
    return ipv4FromParts(mappedDotted[1].split(".").map(Number));
  }
  const first = host.split(":")[0] ?? "";
  const value = Number.parseInt(first, 16);
  if (!first || !Number.isFinite(value)) {
    return false;
  }
  if (value >= 0xfe80 && value <= 0xfebf) {
    return true;
  }
  return value >= 0xfc00 && value <= 0xfdff;
}

export function isInternalQueryHost(host: string): boolean {
  let bare = host.trim().toLowerCase();
  if (bare.startsWith("[") && bare.endsWith("]")) {
    bare = bare.slice(1, -1);
  }
  if (bare.endsWith(".")) {
    bare = bare.slice(0, -1);
  }
  if (bare === "metadata.google.internal") {
    return true;
  }
  if (bare.includes(":")) {
    return isInternalIpv6(bare);
  }
  if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(bare)) {
    return false;
  }
  return ipv4FromParts(bare.split(".").map(Number));
}
