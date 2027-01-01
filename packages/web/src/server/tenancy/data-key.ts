import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { organizationCollection } from "../db.ts";
import { getEnv } from "../env.ts";
import { requireOrganization } from "./context.ts";
import type { TenantCollection } from "./tenant-collection.ts";

/** The key of one organization. `DASH_SECRET` protects it. */
interface DataKeyDoc {
  _id: "data_key";
  wrapped: string;
}

/** Encrypt and decrypt the connection settings of one data source. */
export interface SourceCipher {
  encrypt(sourceId: string, value: unknown): string;
  decrypt<T>(sourceId: string, payload: string): T;
}

function dataKeys(): Promise<TenantCollection<DataKeyDoc>> {
  return organizationCollection<DataKeyDoc>("settings");
}

/** The key that protects organization keys. It comes from `DASH_SECRET`. */
function wrappingKey(secret = getEnv().secret): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, "", "dash organization key v1", 32));
}

/** AES-256-GCM. `context` is not secret. Decryption fails when it is different. */
function seal(key: Buffer, context: string, plaintext: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(context));
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return ["v2", ...[iv, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64url"))].join(".");
}

function unseal(key: Buffer, context: string, payload: string): Buffer {
  const [version, iv, tag, encrypted, extra] = payload.split(".");
  if (version !== "v2" || !iv || !tag || !encrypted || extra !== undefined) {
    throw new Error("Invalid encrypted payload");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(context)).setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(encrypted, "base64url")), decipher.final()]);
}

/** Create the key of the current organization. A second call keeps the first key. */
export async function ensureDataKey(): Promise<void> {
  const organizationId = requireOrganization().id;
  const wrapped = seal(wrappingKey(), `key:${organizationId}`, randomBytes(32));
  await (await dataKeys()).updateOne(
    { _id: "data_key" },
    { $setOnInsert: { wrapped } },
    { upsert: true },
  );
}

/**
 * Protect the key of the current organization with the current `DASH_SECRET`,
 * and not with the old one. The key stays the same, so no connection changes.
 * A second call changes nothing.
 */
export async function changeSecretOfDataKey(oldSecret: string): Promise<boolean> {
  const { id } = requireOrganization();
  const collection = await dataKeys();
  const row = await collection.findOne({ _id: "data_key" });
  if (!row) return false;
  const context = `key:${id}`;
  try {
    unseal(wrappingKey(), context, row.wrapped);
    return false;
  } catch {
    // The current secret does not open this key, so the old one must.
  }
  const wrapped = seal(wrappingKey(), context, unseal(wrappingKey(oldSecret), context, row.wrapped));
  await collection.updateOne({ _id: "data_key", wrapped: row.wrapped }, { $set: { wrapped } });
  return true;
}

/** The cipher for the current organization. */
export async function sourceCipher(): Promise<SourceCipher> {
  const { id } = requireOrganization();
  const row = await (await dataKeys()).findOne({ _id: "data_key" });
  if (!row) throw new Error("The encryption key of this organization is missing");
  const key = unseal(wrappingKey(), `key:${id}`, row.wrapped);
  const context = (sourceId: string) => `source:${id}:${sourceId}`;
  return {
    encrypt: (sourceId, value) => seal(key, context(sourceId), Buffer.from(JSON.stringify(value))),
    decrypt: <T>(sourceId: string, payload: string): T =>
      JSON.parse(unseal(key, context(sourceId), payload).toString("utf8")) as T,
  };
}
