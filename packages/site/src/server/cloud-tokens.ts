import type { AccountWithOrganization } from "./accounts";
import { findAccount } from "./accounts";
import { hashToken, newId, newToken } from "./crypto";
import { getDb } from "./db";

export type CloudApiTokenDoc = {
  _id: string;
  accountId: string;
  organizationId: string;
  tokenHash: string;
  createdAt: Date;
  revokedAt: Date | null;
};

function tokens(db: Awaited<ReturnType<typeof getDb>>) {
  return db.collection<CloudApiTokenDoc>("cloud_api_tokens");
}

export async function ensureCloudTokenIndexes(): Promise<void> {
  const db = await getDb();
  await tokens(db).createIndex({ tokenHash: 1 }, { unique: true, name: "cloud_api_tokens_hash" });
  await tokens(db).createIndex({ organizationId: 1 }, { name: "cloud_api_tokens_organization" });
}

/** Issue one owner token. The caller shows the token once. */
export async function issueCloudApiToken(
  accountId: string,
  organizationId: string,
): Promise<{ tokenId: string; token: string }> {
  await ensureCloudTokenIndexes();
  const token = newToken();
  const tokenId = newId();
  await tokens(await getDb()).insertOne({
    _id: tokenId,
    accountId,
    organizationId,
    tokenHash: hashToken(token),
    createdAt: new Date(),
    revokedAt: null,
  });
  return { tokenId, token };
}

export async function findCloudApiTokenAccount(
  token: string,
): Promise<AccountWithOrganization | null> {
  await ensureCloudTokenIndexes();
  const row = await tokens(await getDb()).findOne({
    tokenHash: hashToken(token),
    revokedAt: null,
  });
  if (!row) return null;
  const account = await findAccount(row.accountId);
  if (!account) return null;
  if (account.organization._id !== row.organizationId) return null;
  if (account.account.role !== "owner") return null;
  return account;
}

export async function revokeCloudApiToken(
  organizationId: string,
  tokenId: string,
): Promise<boolean> {
  await ensureCloudTokenIndexes();
  const result = await tokens(await getDb()).updateOne(
    { _id: tokenId, organizationId, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  );
  return result.matchedCount === 1;
}
