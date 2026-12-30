import { type Collection, type Db, MongoClient } from "mongodb";
import type { PlanId } from "~/content/plans";
import { cloudMongoUri } from "./env";

export type AccountDoc = {
  _id: string;
  /** Lowercase, with no surrounding spaces. A unique index enforces one account for each email. */
  email: string;
  name: string;
  passwordHash: string;
  organizationId: string;
  role: "owner";
  createdAt: Date;
};

export type OrganizationDoc = {
  _id: string;
  name: string;
  /** "cloud" is the one plan from before Free, Pro, and Business. */
  plan: PlanId | "cloud";
  ownerAccountId: string;
  createdAt: Date;
};

export type SessionDoc = {
  _id: string;
  accountId: string;
  /** SHA-256 of the session token. The token itself is only in the cookie. */
  tokenHash: string;
  /** A TTL index deletes the session after this time. */
  expiresAt: Date;
  createdAt: Date;
};

export type LoginThrottleDoc = {
  /** The normalized email. */
  _id: string;
  /** Sign-in attempts in the window. A correct sign-in deletes the record. */
  attempts: number;
  /** A TTL index deletes the record 15 minutes after this time. */
  windowStartedAt: Date;
};

/** How long the failed sign-in counter lives, in seconds. */
export const THROTTLE_WINDOW_SECONDS = 15 * 60;

export type PasswordlessSendDoc = {
  /** The normalized email. */
  _id: string;
  /** Sign-in emails in the window. */
  attempts: number;
  /** A TTL index deletes the record 15 minutes after this time. */
  windowStartedAt: Date;
};

/** How long the sign-in email counter lives, in seconds. */
export const PASSWORDLESS_SEND_WINDOW_SECONDS = 15 * 60;

/** Sign-in emails one address can receive in the window. */
export const PASSWORDLESS_SEND_MAX = 5;

export type WaitlistDoc = {
  _id: string;
  /** Lowercase, with no surrounding spaces. A unique index keeps one row for each email. */
  email: string;
  name?: string;
  company?: string;
  note?: string;
  status: "pending";
  createdAt: Date;
};

export type WaitlistThrottleDoc = {
  /** The client address. */
  _id: string;
  attempts: number;
  windowStartedAt: Date;
};

/** How long the waitlist address counter lives, in seconds. */
export const WAITLIST_WINDOW_SECONDS = 15 * 60;

/** Waitlist submits that one address can send in the window. */
export const WAITLIST_MAX = 5;

type DbState = { uri: string; client: MongoClient; db: Promise<Db> };

// Next.js reloads modules in development. Keep one client for each process.
const cache = globalThis as typeof globalThis & { __dashCloudDb?: DbState };

async function ensureIndexes(db: Db): Promise<void> {
  await Promise.all([
    db.collection("accounts").createIndex({ email: 1 }, { unique: true, name: "accounts_email" }),
    db
      .collection("organizations")
      .createIndex({ ownerAccountId: 1 }, { name: "organizations_owner" }),
    db
      .collection("sessions")
      .createIndex({ tokenHash: 1 }, { unique: true, name: "sessions_token_hash" }),
    db
      .collection("sessions")
      .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "sessions_expiry" }),
    db
      .collection("login_throttle")
      .createIndex(
        { windowStartedAt: 1 },
        { expireAfterSeconds: THROTTLE_WINDOW_SECONDS, name: "login_throttle_expiry" },
      ),
    db
      .collection("passwordless_send")
      .createIndex(
        { windowStartedAt: 1 },
        { expireAfterSeconds: PASSWORDLESS_SEND_WINDOW_SECONDS, name: "passwordless_send_expiry" },
      ),
    db.collection("waitlist").createIndex({ email: 1 }, { unique: true, name: "waitlist_email" }),
    db
      .collection("waitlist_throttle")
      .createIndex(
        { windowStartedAt: 1 },
        { expireAfterSeconds: WAITLIST_WINDOW_SECONDS, name: "waitlist_throttle_expiry" },
      ),
  ]);
}

/** Connects on the first call and creates the indexes. Later calls use the same client. */
export async function getDb(): Promise<Db> {
  const uri = cloudMongoUri();
  const current = cache.__dashCloudDb;
  if (current && current.uri === uri) return current.db;
  if (current) await current.client.close().catch(() => undefined);

  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  const db = client.connect().then(async (connected) => {
    const database = connected.db();
    await ensureIndexes(database);
    return database;
  });
  const state: DbState = { uri, client, db };
  cache.__dashCloudDb = state;
  // A failed connection must not stay cached. The next request tries again.
  db.catch(() => {
    if (cache.__dashCloudDb === state) cache.__dashCloudDb = undefined;
  });
  return db;
}

/** Closes the client. Tests call this after they drop their database. */
export async function closeDb(): Promise<void> {
  const current = cache.__dashCloudDb;
  cache.__dashCloudDb = undefined;
  if (current) await current.client.close();
}

export const accounts = (db: Db): Collection<AccountDoc> => db.collection<AccountDoc>("accounts");
export const organizations = (db: Db): Collection<OrganizationDoc> =>
  db.collection<OrganizationDoc>("organizations");
export const sessions = (db: Db): Collection<SessionDoc> => db.collection<SessionDoc>("sessions");
export const loginThrottle = (db: Db): Collection<LoginThrottleDoc> =>
  db.collection<LoginThrottleDoc>("login_throttle");
export const passwordlessSend = (db: Db): Collection<PasswordlessSendDoc> =>
  db.collection<PasswordlessSendDoc>("passwordless_send");
export const waitlist = (db: Db): Collection<WaitlistDoc> => db.collection<WaitlistDoc>("waitlist");
export const waitlistThrottle = (db: Db): Collection<WaitlistThrottleDoc> =>
  db.collection<WaitlistThrottleDoc>("waitlist_throttle");
