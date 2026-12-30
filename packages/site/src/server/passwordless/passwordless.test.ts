import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createAccount, verifyCredentials } from "../accounts";
import { getDb } from "../db";
import { findSessionAccount } from "../sessions";
import { dropTestDatabase, useTestDatabase } from "../test-db";
import { requestPasswordlessAction } from "./actions";
import { getPasswordlessAuth, resetPasswordlessAuthForTests } from "./auth";
import { exchangePasswordlessSession } from "./exchange";
import { authRequestHeaders } from "./origin";
import { requestPasswordlessSignIn } from "./request";

const resend = vi.hoisted(() => ({
  send: vi.fn(async (_payload: { text: string }) => ({ data: { id: "email_test" }, error: null })),
}));

vi.mock("resend", () => ({
  Resend: class {
    emails = { send: resend.send };
  },
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3001", "x-forwarded-proto": "http" }),
}));

const origin = "http://localhost:3001";
const secret = "unit-test-secret-with-32-characters";
const signUp = {
  name: "Grace Hopper",
  email: "grace@example.com",
  organization: "Compiler Co",
  password: "a long passphrase",
};

function form(email: string): FormData {
  const data = new FormData();
  data.set("email", email);
  return data;
}

function cookieHeader(response: Response): string {
  const lines =
    typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const pairs = lines.map((line) => line.split(";")[0]?.trim()).filter((line) => line);
  if (pairs.length > 0) return pairs.join("; ");
  return response.headers.get("set-cookie")?.split(";")[0] ?? "";
}

function sentMail(): { url: string; code: string; text: string } {
  const payload = resend.send.mock.calls.at(-1)?.[0];
  if (!payload) throw new Error("The test email has no link or code.");
  const code = /enter this code: (\d{6})/.exec(payload.text)?.[1];
  const url = payload.text.split("\n").find((line) => line.startsWith("http"));
  if (!code || !url) throw new Error("The test email has no link or code.");
  return { url, code, text: payload.text };
}

beforeEach(() => {
  resend.send.mockClear();
  useTestDatabase();
  resetPasswordlessAuthForTests();
  process.env.AUTH_PASSWORDLESS = "true";
  process.env.BETTER_AUTH_SECRET = secret;
  process.env.RESEND_API_KEY = "re_test_not_a_real_key";
  process.env.AUTH_EMAIL_FROM = "Dash Cloud <login@example.com>";
});

afterEach(async () => {
  await dropTestDatabase();
  resetPasswordlessAuthForTests();
  delete process.env.AUTH_PASSWORDLESS;
  delete process.env.BETTER_AUTH_SECRET;
  delete process.env.RESEND_API_KEY;
  delete process.env.AUTH_EMAIL_FROM;
});

describe("passwordless sign-in", () => {
  test("sends one email, then the code opens a Dash Cloud session", async () => {
    const { accountId } = await createAccount(signUp);
    const result = await requestPasswordlessSignIn({ email: "GRACE@example.com", origin });

    expect(result).toEqual({ status: "sent" });
    expect(resend.send).toHaveBeenCalledOnce();
    const mail = sentMail();
    expect(mail.url).toContain("/api/better-auth/magic-link/verify");
    expect(mail.url.startsWith(origin)).toBe(true);
    const rows = await (await getDb()).collection("auth_verification").find().toArray();
    const stored = JSON.stringify(rows);
    expect(stored).not.toContain(mail.code);
    expect(stored).not.toContain(new URL(mail.url).searchParams.get("token"));
    expect(await (await getDb()).collection("accounts").countDocuments()).toBe(1);

    const auth = await getPasswordlessAuth();
    const response = await auth.api.signInEmailOTP({
      body: { email: signUp.email, otp: mail.code },
      headers: authRequestHeaders(origin),
      asResponse: true,
    });
    expect(response.status).toBe(200);
    const exchanged = await exchangePasswordlessSession(
      new Request(`${origin}/api/auth/passwordless/finish/`, {
        method: "POST",
        headers: { cookie: cookieHeader(response), origin, host: "localhost:3001" },
      }),
    );
    expect(exchanged.ok).toBe(true);
    if (!exchanged.ok) return;
    const current = await findSessionAccount(exchanged.token);
    expect(current?.account.email).toBe(signUp.email);
    expect(await verifyCredentials(signUp.email, signUp.password)).toBe(accountId);
  });

  test("the link opens a Dash Cloud session", async () => {
    await createAccount(signUp);
    await requestPasswordlessSignIn({ email: signUp.email, origin });
    const mail = sentMail();
    const token = new URL(mail.url).searchParams.get("token");
    expect(token).toEqual(expect.any(String));

    const auth = await getPasswordlessAuth();
    const response = await auth.api.magicLinkVerify({
      query: { token: token ?? "", callbackURL: "/api/auth/passwordless/finish/" },
      headers: authRequestHeaders(origin),
      asResponse: true,
    });
    expect(response.status).toBeLessThan(400);
    const exchanged = await exchangePasswordlessSession(
      new Request(`${origin}/api/auth/passwordless/finish/`, {
        headers: { cookie: cookieHeader(response), origin, host: "localhost:3001" },
      }),
    );
    expect(exchanged.ok).toBe(true);
    if (!exchanged.ok) return;
    expect((await findSessionAccount(exchanged.token))?.account.email).toBe(signUp.email);
  });

  test("an unknown email gets no mail and the same form result as a real account", async () => {
    await createAccount(signUp);
    const absent = await requestPasswordlessSignIn({ email: "nobody@example.com", origin });
    expect(absent).toEqual({ status: "absent" });
    expect(resend.send).not.toHaveBeenCalled();
    expect(await (await getDb()).collection("accounts").countDocuments()).toBe(1);
    expect(
      await (await getDb()).collection("accounts").findOne({ email: "nobody@example.com" }),
    ).toBeNull();

    const sent = await requestPasswordlessAction({}, form(signUp.email));
    const hidden = await requestPasswordlessAction({}, form("nobody@example.com"));
    expect(sent).toMatchObject({ sent: true, email: signUp.email });
    expect(hidden).toMatchObject({ sent: true, email: "nobody@example.com" });
    expect(sent.error).toBeUndefined();
    expect(hidden.error).toBeUndefined();
  });

  test("stays off until the flag is set", async () => {
    delete process.env.AUTH_PASSWORDLESS;
    const result = await requestPasswordlessSignIn({ email: signUp.email, origin });
    expect(result).toEqual({ status: "off" });
    expect(resend.send).not.toHaveBeenCalled();
  });

  test("a missing Resend key fails at send time for every address", async () => {
    await createAccount(signUp);
    delete process.env.RESEND_API_KEY;
    await expect(requestPasswordlessSignIn({ email: signUp.email, origin })).rejects.toThrow(
      "RESEND_API_KEY is not set.",
    );
    await expect(
      requestPasswordlessSignIn({ email: "nobody@example.com", origin }),
    ).rejects.toThrow("RESEND_API_KEY is not set.");
    const known = await requestPasswordlessAction({}, form(signUp.email));
    const unknown = await requestPasswordlessAction({}, form("nobody@example.com"));
    expect(known.error).toBe("RESEND_API_KEY is not set.");
    expect(unknown.error).toBe(known.error);
    expect(resend.send).not.toHaveBeenCalled();
  });

  test("stops after five sign-in emails in 15 minutes", async () => {
    await createAccount(signUp);
    const results = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      results.push(await requestPasswordlessSignIn({ email: signUp.email, origin }));
    }
    expect(results.slice(0, 5).every((result) => result.status === "sent")).toBe(true);
    expect(results[5]).toEqual({ status: "limited", window: "quarter-hour" });
    expect(resend.send).toHaveBeenCalledTimes(5);
  });
});
