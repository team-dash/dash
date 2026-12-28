import type {
  GatewayAuditRecord,
  GatewayAuditStore,
  GatewayGrant,
  GatewayOAuthClient,
  GatewayOAuthCode,
  GatewayOAuthStore,
  GatewayRateLimiter,
  GatewayRateLimitResult,
} from "@dash/cloud";
import type { Collection, Db } from "mongodb";
import { getDb } from "./db";

type ClientDoc = GatewayOAuthClient & { _id: string };
type CodeDoc = GatewayOAuthCode & { _id: string; expiresAtDate: Date };
type GrantDoc = GatewayGrant & { _id: string };
type AuditDoc = GatewayAuditRecord & { _id: string };
type RateDoc = { _id: string; count: number; resetAt: Date };

async function db(): Promise<Db> {
  return getDb();
}

function clients(database: Db): Collection<ClientDoc> {
  return database.collection<ClientDoc>("cloud_gateway_oauth_clients");
}
function codes(database: Db): Collection<CodeDoc> {
  return database.collection<CodeDoc>("cloud_gateway_oauth_codes");
}
function grants(database: Db): Collection<GrantDoc> {
  return database.collection<GrantDoc>("cloud_gateway_grants");
}
function auditRows(database: Db): Collection<AuditDoc> {
  return database.collection<AuditDoc>("cloud_gateway_audit");
}
function rates(database: Db): Collection<RateDoc> {
  return database.collection<RateDoc>("cloud_gateway_rate");
}

export async function ensureGatewayIndexes(): Promise<void> {
  const database = await db();
  await Promise.all([
    codes(database).createIndex({ codeHash: 1 }, { unique: true, name: "cloud_gateway_code_hash" }),
    codes(database).createIndex(
      { expiresAtDate: 1 },
      { expireAfterSeconds: 0, name: "cloud_gateway_code_expiry" },
    ),
    grants(database).createIndex(
      { accessTokenHash: 1 },
      { unique: true, sparse: true, name: "cloud_gateway_access_hash" },
    ),
    grants(database).createIndex(
      { refreshTokenHash: 1 },
      { unique: true, sparse: true, name: "cloud_gateway_refresh_hash" },
    ),
    grants(database).createIndex(
      { previousRefreshTokenHash: 1 },
      { name: "cloud_gateway_previous_refresh" },
    ),
    grants(database).createIndex({ accountId: 1 }, { name: "cloud_gateway_grant_account" }),
    auditRows(database).createIndex(
      { organizationId: 1, createdAt: -1 },
      { name: "cloud_gateway_audit_org" },
    ),
    rates(database).createIndex(
      { resetAt: 1 },
      { expireAfterSeconds: 0, name: "cloud_gateway_rate_expiry" },
    ),
  ]);
}

function toClient(doc: ClientDoc): GatewayOAuthClient {
  const { _id, ...row } = doc;
  return { ...row, clientId: row.clientId || _id };
}
function toCode(doc: CodeDoc): GatewayOAuthCode {
  const { _id, ...row } = doc;
  return { ...row, codeId: row.codeId || _id };
}
function toGrant(doc: GrantDoc): GatewayGrant {
  const { _id, ...row } = doc;
  return { ...row, grantId: row.grantId || _id };
}

export class MongoGatewayOAuthStore implements GatewayOAuthStore {
  async insertClient(client: GatewayOAuthClient): Promise<void> {
    await ensureGatewayIndexes();
    await clients(await db()).insertOne({ ...client, _id: client.clientId });
  }
  async getClient(clientId: string): Promise<GatewayOAuthClient | undefined> {
    await ensureGatewayIndexes();
    const row = await clients(await db()).findOne({ _id: clientId });
    return row ? toClient(row) : undefined;
  }
  async insertCode(code: GatewayOAuthCode): Promise<void> {
    await ensureGatewayIndexes();
    await codes(await db()).insertOne({
      ...code,
      _id: code.codeId,
      expiresAtDate: new Date(code.expiresAt),
    });
  }
  async getCodeByHash(codeHash: string): Promise<GatewayOAuthCode | undefined> {
    await ensureGatewayIndexes();
    const row = await codes(await db()).findOne({ codeHash });
    return row ? toCode(row) : undefined;
  }
  async claimCode(codeId: string, usedAt: string): Promise<boolean> {
    const result = await codes(await db()).updateOne(
      { _id: codeId, usedAt: null },
      { $set: { usedAt } },
    );
    return result.modifiedCount === 1;
  }
  async insertGrant(grant: GatewayGrant): Promise<void> {
    await ensureGatewayIndexes();
    await grants(await db()).insertOne({ ...grant, _id: grant.grantId });
  }
  async getGrant(grantId: string): Promise<GatewayGrant | undefined> {
    const row = await grants(await db()).findOne({ _id: grantId });
    return row ? toGrant(row) : undefined;
  }
  async findGrantByAccessHash(accessTokenHash: string): Promise<GatewayGrant | undefined> {
    const row = await grants(await db()).findOne({ accessTokenHash });
    return row ? toGrant(row) : undefined;
  }
  async findGrantByRefreshHash(refreshTokenHash: string): Promise<GatewayGrant | undefined> {
    const row = await grants(await db()).findOne({ refreshTokenHash });
    return row ? toGrant(row) : undefined;
  }
  async findGrantByPreviousRefreshHash(
    refreshTokenHash: string,
  ): Promise<GatewayGrant | undefined> {
    const row = await grants(await db()).findOne({ previousRefreshTokenHash: refreshTokenHash });
    return row ? toGrant(row) : undefined;
  }
  async rotateGrantTokens(input: {
    grantId: string;
    expectedRefreshHash: string | null;
    accessTokenHash: string;
    refreshTokenHash: string;
    previousRefreshTokenHash: string | null;
    accessExpiresAt: string;
    grantExpiresAt: string;
  }): Promise<boolean> {
    const filter =
      input.expectedRefreshHash === null
        ? { _id: input.grantId, revokedAt: null, refreshTokenHash: null }
        : { _id: input.grantId, revokedAt: null, refreshTokenHash: input.expectedRefreshHash };
    const result = await grants(await db()).updateOne(filter, {
      $set: {
        accessTokenHash: input.accessTokenHash,
        refreshTokenHash: input.refreshTokenHash,
        previousRefreshTokenHash: input.previousRefreshTokenHash,
        accessExpiresAt: input.accessExpiresAt,
        grantExpiresAt: input.grantExpiresAt,
      },
    });
    return result.modifiedCount === 1;
  }
  async revokeGrant(grantId: string, revokedAt: string): Promise<void> {
    await grants(await db()).updateOne({ _id: grantId, revokedAt: null }, { $set: { revokedAt } });
  }
}

export class MongoGatewayAuditStore implements GatewayAuditStore {
  async append(record: GatewayAuditRecord): Promise<void> {
    await ensureGatewayIndexes();
    await auditRows(await db()).insertOne({ ...record, _id: record.auditId });
  }
}

export class MongoGatewayRateLimiter implements GatewayRateLimiter {
  async hit(
    key: string,
    limit: number,
    windowMs: number,
    now = Date.now(),
  ): Promise<GatewayRateLimitResult> {
    await ensureGatewayIndexes();
    const collection = rates(await db());
    const nowDate = new Date(now);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const updated = await collection.findOneAndUpdate(
        { _id: key, resetAt: { $gt: nowDate }, count: { $lt: limit } },
        { $inc: { count: 1 } },
        { returnDocument: "after" },
      );
      if (updated) return { ok: true };
      const current = await collection.findOne({ _id: key });
      if (current && current.resetAt.getTime() > now && current.count >= limit) {
        return {
          ok: false,
          retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt.getTime() - now) / 1000)),
        };
      }
      try {
        await collection.insertOne({ _id: key, count: 1, resetAt: new Date(now + windowMs) });
        return { ok: true };
      } catch {
        await collection.deleteOne({ _id: key, resetAt: { $lte: nowDate } });
      }
    }
    return { ok: false, retryAfterSeconds: 1 };
  }
}
