import { MongoServerError } from "mongodb";
import { hashSecret } from "./crypto.ts";
import { rateLimits } from "./db.ts";

/**
 * Count one attempt for a key. Return false when the window has no attempts
 * left. MongoDB does the check and the write in one operation, so requests at
 * the same time cannot pass the limit together.
 */
export async function takeAttempt(key: string, max: number, windowMs: number): Promise<boolean> {
  const now = new Date();
  const open = { $gt: ["$expiresAt", now] };
  const count = async () =>
    (await rateLimits()).findOneAndUpdate(
      { _id: hashSecret(key) },
      [
        {
          $set: {
            count: { $cond: [open, { $add: ["$count", 1] }, 1] },
            expiresAt: { $cond: [open, "$expiresAt", new Date(now.getTime() + windowMs)] },
          },
        },
      ],
      { upsert: true, returnDocument: "after" },
    );
  const row = await count().catch((error: unknown) => {
    // Two first attempts both try to insert. The second one then updates.
    if (error instanceof MongoServerError && error.code === 11000) return count();
    throw error;
  });
  return row !== null && row.count <= max;
}

/** Give an attempt back when the work did not occur. */
export async function returnAttempt(key: string): Promise<void> {
  await (await rateLimits()).updateOne({ _id: hashSecret(key), count: { $gt: 0 } }, { $inc: { count: -1 } });
}

export async function clearAttempts(key: string): Promise<void> {
  await (await rateLimits()).deleteOne({ _id: hashSecret(key) });
}
