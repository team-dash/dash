const INSECURE_TLS =
  /^(?:tls|ssl)(?:insecure|allowinvalidcertificates|allowinvalidhostnames)$/i;

/** True when a MongoDB URI turns off TLS certificate or hostname checks. */
export function mongoUriDisablesTlsVerification(uri: string): boolean {
  const queryIndex = uri.indexOf("?");
  if (queryIndex === -1) {
    return false;
  }
  const query = uri.slice(queryIndex + 1).split("#")[0] ?? "";
  for (const part of query.split("&")) {
    const rawKey = part.split("=")[0] ?? "";
    let key = rawKey;
    try {
      key = decodeURIComponent(rawKey.replaceAll("+", " "));
    } catch {
      key = rawKey;
    }
    if (INSECURE_TLS.test(key)) {
      return true;
    }
  }
  return false;
}
