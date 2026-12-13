"use server";

import { headers } from "next/headers";
import { z } from "zod";
import type { PasswordlessFormState } from "~/lib/passwordless";
import { PasswordlessConfigError, passwordlessEnabled } from "./config";
import { originFromHeaders } from "./origin";
import { requestPasswordlessSignIn } from "./request";

const emailSchema = z
  .string()
  .trim()
  .max(254, "Use a shorter email address.")
  .pipe(z.email("Enter a valid email address."));

function text(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

function limitMessage(window: "minute" | "quarter-hour"): string {
  if (window === "minute") return "Too many sign-in emails. Wait one minute, then try again.";
  return "Too many sign-in emails. Wait 15 minutes, then try again.";
}

/** Sends the sign-in link and the code, or reports that the form cannot send. */
export async function requestPasswordlessAction(
  _previous: PasswordlessFormState,
  formData: FormData,
): Promise<PasswordlessFormState> {
  const email = text(formData, "email");
  const parsed = emailSchema.safeParse(email);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message, email };
  if (!passwordlessEnabled()) return { error: "Passwordless sign-in is off.", email: parsed.data };

  try {
    const origin = originFromHeaders(await headers());
    const result = await requestPasswordlessSignIn({ email: parsed.data, origin });
    if (result.status === "off")
      return { error: "Passwordless sign-in is off.", email: parsed.data };
    if (result.status === "limited") {
      return { error: limitMessage(result.window), email: parsed.data };
    }
    return { sent: true, email: parsed.data };
  } catch (error) {
    if (error instanceof PasswordlessConfigError)
      return { error: error.message, email: parsed.data };
    console.error("Passwordless sign-in failed", error);
    return { error: "The sign-in email was not sent. Try again later.", email: parsed.data };
  }
}
