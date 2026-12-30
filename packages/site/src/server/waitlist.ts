import { MongoServerError } from "mongodb";
import { z } from "zod";
import { normalizeEmail } from "./accounts";
import { newId } from "./crypto";
import { getDb, WAITLIST_MAX, WAITLIST_WINDOW_SECONDS, waitlist, waitlistThrottle } from "./db";

export const WAITLIST_SUCCESS = "We received your request. We will contact you about access.";

export const WAITLIST_RATE_LIMITED = "Too many waitlist requests. Try again later.";

export const WAITLIST_NAME_MAX = 80;
export const WAITLIST_COMPANY_MAX = 80;
export const WAITLIST_NOTE_MAX = 500;
export const WAITLIST_EMAIL_MAX = 254;

const waitlistSchema = z.object({
  email: z
    .string()
    .trim()
    .min(1, "Enter your email.")
    .max(WAITLIST_EMAIL_MAX, "Use a shorter email address.")
    .pipe(z.email("Enter a valid email address.")),
  name: z
    .string()
    .trim()
    .max(WAITLIST_NAME_MAX, "Use 80 or fewer characters for your name.")
    .optional(),
  company: z
    .string()
    .trim()
    .max(WAITLIST_COMPANY_MAX, "Use 80 or fewer characters for the company name.")
    .optional(),
  note: z
    .string()
    .trim()
    .max(WAITLIST_NOTE_MAX, "Use 500 or fewer characters for the note.")
    .optional(),
});

export type WaitlistInput = {
  email: string;
  name?: string;
  company?: string;
  note?: string;
};

export type WaitlistResult = { ok: true; message: string } | { ok: false; message: string };

const isDuplicateKey = (error: unknown): boolean =>
  error instanceof MongoServerError && error.code === 11000;

function optionalText(value: string | undefined): string | undefined {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : undefined;
}

const WAITLIST_IP_MAX = 64;

function clientAddress(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim() ?? "";
  if (trimmed.length === 0 || trimmed.length > WAITLIST_IP_MAX) return undefined;
  return trimmed;
}

/**
 * Reads the client address for the waitlist limit.
 * Cloudflare sets `cf-connecting-ip`. A client can set the first `x-forwarded-for` hop.
 * Use the last forwarded hop when Cloudflare does not send the connecting address.
 */
export function waitlistClientIp(headerStore: { get(name: string): string | null }): string {
  const connecting = clientAddress(headerStore.get("cf-connecting-ip"));
  if (connecting) return connecting;
  const forwarded = headerStore.get("x-forwarded-for");
  if (forwarded) {
    const hops = forwarded.split(",");
    for (let index = hops.length - 1; index >= 0; index -= 1) {
      const hop = clientAddress(hops[index]);
      if (hop) return hop;
    }
  }
  const realIp = clientAddress(headerStore.get("x-real-ip"));
  return realIp || "local";
}

/**
 * Reserves one waitlist submit for the address.
 * Returns false when the window has no submits left.
 */
export async function reserveWaitlistSubmit(ip: string): Promise<boolean> {
  const collection = waitlistThrottle(await getDb());
  const windowStart = new Date(Date.now() - WAITLIST_WINDOW_SECONDS * 1000);
  await collection.deleteOne({ _id: ip, windowStartedAt: { $lte: windowStart } });

  const open = { _id: ip, attempts: { $lt: WAITLIST_MAX } };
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

/**
 * Stores a waitlist row. A second submit for the same email keeps the first row
 * and still returns the generic success message.
 */
export async function joinWaitlist(input: WaitlistInput, ip: string): Promise<WaitlistResult> {
  if (!(await reserveWaitlistSubmit(ip))) {
    return { ok: false, message: WAITLIST_RATE_LIMITED };
  }

  const parsed = waitlistSchema.safeParse({
    email: input.email,
    name: input.name ?? "",
    company: input.company ?? "",
    note: input.note ?? "",
  });
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? "Enter a valid email address.",
    };
  }

  const email = normalizeEmail(parsed.data.email);
  const name = optionalText(parsed.data.name);
  const company = optionalText(parsed.data.company);
  const note = optionalText(parsed.data.note);

  try {
    await waitlist(await getDb()).updateOne(
      { email },
      {
        $setOnInsert: {
          _id: newId(),
          email,
          ...(name ? { name } : {}),
          ...(company ? { company } : {}),
          ...(note ? { note } : {}),
          status: "pending",
          createdAt: new Date(),
        },
      },
      { upsert: true },
    );
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
  }

  return { ok: true, message: WAITLIST_SUCCESS };
}
