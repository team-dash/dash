import { Resend } from "resend";
import { PasswordlessConfigError } from "./config";

export type SignInEmail = {
  to: string;
  url: string;
  code: string;
};

/** Reads the Resend key and the From address. A missing value throws at send time. */
export function readEmailConfig(): { apiKey: string; from: string } {
  const apiKey = process.env.RESEND_API_KEY?.trim() ?? "";
  const from = process.env.AUTH_EMAIL_FROM?.trim() ?? "";
  if (!apiKey) throw new PasswordlessConfigError("RESEND_API_KEY is not set.");
  if (!from) throw new PasswordlessConfigError("AUTH_EMAIL_FROM is not set.");
  if (!from.includes("@") || /[\r\n]/.test(from)) {
    throw new PasswordlessConfigError("AUTH_EMAIL_FROM must be an email address.");
  }
  return { apiKey, from };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Sends one email that contains the sign-in link and the code. */
export async function sendPasswordlessEmail(input: SignInEmail): Promise<void> {
  const { apiKey, from } = readEmailConfig();
  const resend = new Resend(apiKey);
  const text = [
    "Sign in to Dash Cloud.",
    "",
    "Open this link:",
    input.url,
    "",
    `Or enter this code: ${input.code}`,
    "",
    "The link and the code expire in 5 minutes.",
    "",
  ].join("\n");
  const html = [
    "<p>Sign in to Dash Cloud.</p>",
    `<p><a href="${escapeHtml(input.url)}">Open the sign-in link</a></p>`,
    `<p>Or enter this code: <strong>${escapeHtml(input.code)}</strong></p>`,
    "<p>The link and the code expire in 5 minutes.</p>",
  ].join("");
  const result = await resend.emails.send({
    from,
    to: input.to,
    subject: "Sign in to Dash Cloud",
    text,
    html,
  });
  if (result.error) {
    throw new Error(`Resend refused the email: ${result.error.message}`);
  }
}
