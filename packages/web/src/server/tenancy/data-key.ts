import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import type { Collection } from "mongodb";
import { decryptJson, encryptJson } from "../crypto.ts";
import { settingsCollection } from "../db.ts";
import { getEnv } from "../env.ts";
import { currentOrganization, requireOrganization } from "./context.ts";

/**
 * The key of one organization. It is in the database of the organization, so
 * that a single-organization install can still read it after a move back.
 */
interface DataKeyDoc {
  _id: "data_key";
  organizationId: string;
  wrapped: string;
  /** True only when the organization had data before it had a key. */
  readsOldFormat: boolean;
}

/** Encrypt and decrypt the connection settings of one data source. */
export interface SourceCipher {
  encrypt(sourceId: string, value: unknown): string;
  decrypt<T>(sourceId: string, payload: string): T;
}

function dataKeys(): Promise<Collection<DataKeyDoc>> {
  return settingsCollection<DataKeyDoc>("settings");
}

/** The key that protects organization keys. It comes from `DASH_SECRET`. */
function wrappingKey(): Buffer {
  return Buffer.from(hkdfSync("sha256", getEnv().secret, "", "dash organization key v1", 32));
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
export async function ensureDataKey(readsOldFormat: boolean): Promise<void> {
  const organizationId = requireOrganization().id;
  const wrapped = seal(wrappingKey(), `key:${organizationId}`, randomBytes(32));
  await (await dataKeys()).updateOne(
    { _id: "data_key" },
    { $setOnInsert: { organizationId, wrapped, readsOldFormat } },
    { upsert: true },
  );
}

/** The cipher for the current organization, or for a single-organization install. */
export async function sourceCipher(): Promise<SourceCipher> {
  const row = await (await dataKeys()).findOne({ _id: "data_key" });
  const organization = currentOrganization();
  if (organization && row?.organizationId !== organization.id) {
    throw new Error("The encryption key of this organization is missing");
  }
  const { secret } = getEnv();
  if (!row) {
    return {
      encrypt: (_sourceId, value) => encryptJson(value, secret),
      decrypt: (_sourceId, payload) => decryptJson(payload, secret),
    };
  }
  const key = unseal(wrappingKey(), `key:${row.organizationId}`, row.wrapped);
  const context = (sourceId: string) => `source:${row.organizationId}:${sourceId}`;
  return {
    encrypt: (sourceId, value) => seal(key, context(sourceId), Buffer.from(JSON.stringify(value))),
    decrypt: <T>(sourceId: string, payload: string): T => {
      // The old format names no organization. Only an organization that had such data can read it.
      if (row.readsOldFormat && payload.startsWith("v1.")) return decryptJson<T>(payload, secret);
      return JSON.parse(unseal(key, context(sourceId), payload).toString("utf8")) as T;
    },
  };
}
