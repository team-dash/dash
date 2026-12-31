import { MongoServerError, type Collection, type Db } from "mongodb";

/** How the database in `MONGODB_URI` was last used. An install with no record holds one organization. */
interface InstallModeDoc {
  _id: "tenancy";
  /** Not set while the first move is in progress. */
  mode?: "multi" | "single";
  /** One server at a time moves an install. The claim ends at this time. */
  moveUntil?: Date;
}

export class InstallModeError extends Error {
  constructor() {
    super(
      "This install holds more than one organization, and DASH_MULTI_TENANCY is false. " +
        "Set DASH_MULTI_TENANCY=true, or run `pnpm org single` to return to one organization.",
    );
    this.name = "InstallModeError";
  }
}

function records(settings: Db): Collection<InstallModeDoc> {
  return settings.collection<InstallModeDoc>("settings");
}

export async function readInstallMode(settings: Db): Promise<InstallModeDoc["mode"]> {
  return (await records(settings).findOne({ _id: "tenancy" }))?.mode;
}

export async function writeInstallMode(settings: Db, mode: "multi" | "single"): Promise<void> {
  await records(settings).updateOne({ _id: "tenancy" }, { $set: { mode }, $unset: { moveUntil: "" } }, { upsert: true });
}

const MOVE_CLAIM_MS = 30_000;

/** Claim the move of this install. The result is undefined while a different server has the claim. */
export async function claimMove(settings: Db): Promise<{ release: () => Promise<void> } | undefined> {
  const now = new Date();
  const until = () => new Date(Date.now() + MOVE_CLAIM_MS);
  try {
    await records(settings).updateOne(
      { _id: "tenancy", mode: { $ne: "multi" }, $or: [{ moveUntil: { $exists: false } }, { moveUntil: { $lt: now } }] },
      { $set: { moveUntil: until() } },
      { upsert: true },
    );
  } catch (error) {
    // The record exists and does not match. A different server has the claim, or the move is complete.
    if (error instanceof MongoServerError && error.code === 11000) return undefined;
    throw error;
  }
  const renewal = setInterval(() => {
    const held = { _id: "tenancy" as const, moveUntil: { $exists: true } };
    records(settings).updateOne(held, { $set: { moveUntil: until() } }).catch(() => undefined);
  }, MOVE_CLAIM_MS / 3);
  renewal.unref();
  return {
    release: async () => {
      clearInterval(renewal);
      await records(settings).updateOne({ _id: "tenancy" }, { $unset: { moveUntil: "" } });
    },
  };
}

/**
 * Stop a single-organization start on a multi-tenant install. Without this
 * check, a new install would show the first-admin page to each visitor.
 */
export async function assertSingleInstall(settings: Db): Promise<void> {
  if ((await readInstallMode(settings)) === "multi") throw new InstallModeError();
}
