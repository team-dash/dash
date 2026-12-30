"use server";

import { headers } from "next/headers";
import { CloudNotConfiguredError } from "./env";
import { joinWaitlist, type WaitlistResult, waitlistClientIp } from "./waitlist";

export type WaitlistFormState = {
  error?: string;
  message?: string;
  values?: { email?: string; name?: string; company?: string; note?: string };
};

const UNAVAILABLE = "Dash Cloud cannot process the request now. Try again later.";

function text(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

function unavailable(error: unknown): string {
  if (error instanceof CloudNotConfiguredError) console.error(error.message);
  else console.error("Dash Cloud waitlist request failed", error);
  return UNAVAILABLE;
}

export async function waitlistAction(
  _previous: WaitlistFormState,
  formData: FormData,
): Promise<WaitlistFormState> {
  const values = {
    email: text(formData, "email"),
    name: text(formData, "name"),
    company: text(formData, "company"),
    note: text(formData, "note"),
  };

  try {
    const result: WaitlistResult = await joinWaitlist(values, waitlistClientIp(await headers()));
    if (!result.ok) return { error: result.message, values };
    return { message: result.message };
  } catch (error) {
    return { error: unavailable(error), values };
  }
}
