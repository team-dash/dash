import { MongoServerError } from "mongodb";
import {
  getDb,
  PASSWORDLESS_SEND_MAX,
  PASSWORDLESS_SEND_WINDOW_SECONDS,
  passwordlessSend,
} from "../db";

const isDuplicateKey = (error: unknown): boolean =>
  error instanceof MongoServerError && error.code === 11000;

/**
 * Reserves one sign-in email for the address.
 * Returns false when the 15-minute window has no sends left.
 */
export async function reservePasswordlessSend(email: string): Promise<boolean> {
  const collection = passwordlessSend(await getDb());
  const windowStart = new Date(Date.now() - PASSWORDLESS_SEND_WINDOW_SECONDS * 1000);
  await collection.deleteOne({ _id: email, windowStartedAt: { $lte: windowStart } });

  const open = { _id: email, attempts: { $lt: PASSWORDLESS_SEND_MAX } };
  try {
    await collection.updateOne(
      open,
      { $inc: { attempts: 1 }, $setOnInsert: { windowStartedAt: new Date() } },
      { upsert: true },
    );
    return true;
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
  }
  const retry = await collection.updateOne(open, { $inc: { attempts: 1 } });
  return retry.modifiedCount === 1;
}
