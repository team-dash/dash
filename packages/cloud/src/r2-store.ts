import { r2BackupConfigured, type BackupStore } from "./storage.ts";

export type R2BackupConfig = {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
};

export type R2Fetch = (
  input: string,
  init: { method: string; headers: Record<string, string>; body?: Uint8Array },
) => Promise<{ ok: boolean; status: number; arrayBuffer: () => Promise<ArrayBuffer> }>;

function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function asBufferSource(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function hmac(key: ArrayBuffer | Uint8Array, data: string): Promise<ArrayBuffer> {
  const raw = key instanceof Uint8Array ? asBufferSource(key) : key;
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    raw,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(data));
}

async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return toHex(await crypto.subtle.digest("SHA-256", asBufferSource(bytes)));
}

async function signingKey(secret: string, dateStamp: string): Promise<ArrayBuffer> {
  const kDate = await hmac(new TextEncoder().encode(`AWS4${secret}`), dateStamp);
  const kRegion = await hmac(kDate, "auto");
  const kService = await hmac(kRegion, "s3");
  return hmac(kService, "aws4_request");
}

/**
 * R2 adapter.
 * The adapter stays unused unless the operator sets each R2 value.
 * This class does not create a bucket or an account.
 */
export class R2BackupStore implements BackupStore {
  readonly name = "r2" as const;

  constructor(
    private readonly config: R2BackupConfig,
    private readonly fetchImpl: R2Fetch = fetch as unknown as R2Fetch,
    private readonly now: () => Date = () => new Date(),
  ) {
    if (!r2BackupConfigured(config)) {
      throw new Error("R2 backup storage is not configured.");
    }
    if (
      !/^[A-Za-z0-9]+$/.test(config.accountId) ||
      !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(config.bucket)
    ) {
      throw new Error("R2 backup storage is not configured.");
    }
  }

  private objectUrl(key: string): string {
    const encoded = key
      .split("/")
      .map((part) => encodeURIComponent(part))
      .join("/");
    return `https://${this.config.accountId}.r2.cloudflarestorage.com/${this.config.bucket}/${encoded}`;
  }

  private async signed(
    method: string,
    key: string,
    body?: Uint8Array,
  ): Promise<{ method: string; headers: Record<string, string>; body?: Uint8Array }> {
    const url = new URL(this.objectUrl(key));
    const at = this.now();
    const amzDate = at.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = await sha256Hex(body ?? new Uint8Array());
    const canonicalHeaders =
      `host:${url.host}\n` + `x-amz-content-sha256:${payloadHash}\n` + `x-amz-date:${amzDate}\n`;
    const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
    const canonicalRequest = [
      method,
      url.pathname,
      "",
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join("\n");
    const credentialScope = `${dateStamp}/auto/s3/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      credentialScope,
      await sha256Hex(canonicalRequest),
    ].join("\n");
    const signature = toHex(await hmac(await signingKey(this.config.secretAccessKey, dateStamp), stringToSign));
    return {
      method,
      headers: {
        Authorization: `AWS4-HMAC-SHA256 Credential=${this.config.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
        "x-amz-content-sha256": payloadHash,
        "x-amz-date": amzDate,
      },
      ...(body ? { body } : {}),
    };
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    const response = await this.fetchImpl(this.objectUrl(key), await this.signed("PUT", key, bytes));
    if (!response.ok) throw new Error("The R2 backup write failed.");
  }

  async get(key: string): Promise<Uint8Array | undefined> {
    const response = await this.fetchImpl(this.objectUrl(key), await this.signed("GET", key));
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error("The R2 backup read failed.");
    return new Uint8Array(await response.arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    const response = await this.fetchImpl(this.objectUrl(key), await this.signed("DELETE", key));
    if (!response.ok && response.status !== 404) throw new Error("The R2 backup delete failed.");
  }
}

/** Build the R2 store only when each setting is present. */
export function r2BackupStoreFromEnv(
  env: {
    DASH_CLOUD_R2_ACCOUNT_ID?: string;
    DASH_CLOUD_R2_ACCESS_KEY_ID?: string;
    DASH_CLOUD_R2_SECRET_ACCESS_KEY?: string;
    DASH_CLOUD_R2_BUCKET?: string;
  },
  fetchImpl?: R2Fetch,
): R2BackupStore | undefined {
  const config = {
    accountId: env.DASH_CLOUD_R2_ACCOUNT_ID ?? "",
    accessKeyId: env.DASH_CLOUD_R2_ACCESS_KEY_ID ?? "",
    secretAccessKey: env.DASH_CLOUD_R2_SECRET_ACCESS_KEY ?? "",
    bucket: env.DASH_CLOUD_R2_BUCKET ?? "",
  };
  if (!r2BackupConfigured(config)) return undefined;
  return new R2BackupStore(config, fetchImpl);
}
