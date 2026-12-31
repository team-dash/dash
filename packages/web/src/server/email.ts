import { Resend } from "resend";

export interface EmailMessage {
  to: string;
  subject: string;
  /** One sentence that says why the person gets this email. */
  reason: string;
  /** The text of the link. */
  action: string;
  url: string;
  /** One sentence about the life of the link. */
  expiry: string;
}

export class EmailNotSentError extends Error {
  constructor(options?: ErrorOptions) {
    super("Dash could not send the email. Try again later.", options);
    this.name = "EmailNotSentError";
  }
}

function emailSettings(env: NodeJS.ProcessEnv = process.env): { apiKey: string; from: string } | undefined {
  const apiKey = env.RESEND_API_KEY?.trim();
  const from = env.AUTH_EMAIL_FROM?.trim();
  return apiKey && from ? { apiKey, from } : undefined;
}

/** Return each problem with the email configuration. Development prints each email in the terminal. */
export function emailProblems(env: NodeJS.ProcessEnv = process.env): string[] {
  const problems: string[] = [];
  const from = env.AUTH_EMAIL_FROM?.trim() ?? "";
  if (from && (!from.includes("@") || /[\r\n]/.test(from))) problems.push("AUTH_EMAIL_FROM must be an email address.");
  if (env.NODE_ENV !== "production") return problems;
  if (!emailSettings(env)) problems.push("Set RESEND_API_KEY and AUTH_EMAIL_FROM. Dash sends sign-in links by email.");
  const url = env.DASH_PUBLIC_URL?.trim() ?? "";
  if (!URL.canParse(url) || new URL(url).protocol !== "https:") {
    problems.push("Set DASH_PUBLIC_URL to the https address of this server.");
  }
  return problems;
}

/**
 * The address for a link in an email. It comes only from the configuration. A
 * request can contain a false host, and the link would then send the token there.
 */
export function emailLink(path: string, token: string): string {
  const configured = process.env.DASH_PUBLIC_URL?.trim();
  if (!configured && process.env.NODE_ENV === "production") throw new Error("DASH_PUBLIC_URL is not set");
  const origin = new URL(configured || `http://localhost:${process.env.PORT?.trim() || "3000"}`).origin;
  // The browser does not send the part after `#`, so the token stays out of access logs.
  return `${origin}${path}#${token}`;
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

/** Send one email. Resend is the only service at this time. */
export async function sendEmail(message: EmailMessage): Promise<void> {
  const subject = message.subject.replace(/\p{Cc}+/gu, " ");
  const text = [message.reason, "", `${message.action}:`, message.url, "", message.expiry, ""].join("\n");
  const settings = emailSettings();
  if (!settings) {
    if (process.env.NODE_ENV === "production") throw new EmailNotSentError();
    console.info(`\nEmail to ${message.to}\nSubject: ${subject}\n\n${text}`);
    return;
  }
  const html = [
    `<p>${escapeHtml(message.reason)}</p>`,
    `<p><a href="${escapeHtml(message.url)}">${escapeHtml(message.action)}</a></p>`,
    `<p>${escapeHtml(message.expiry)}</p>`,
  ].join("");
  const result = await new Resend(settings.apiKey).emails
    .send({ from: settings.from, to: message.to, subject, text, html })
    .catch((cause: unknown) => {
      throw new EmailNotSentError({ cause });
    });
  if (result.error) {
    console.error(`Resend refused an email: ${result.error.message}`);
    throw new EmailNotSentError();
  }
}
