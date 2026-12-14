import { afterEach, describe, expect, test, vi } from "vitest";
import { sendPasswordlessEmail } from "./email";

type SentMail = {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
};

const resend = vi.hoisted(() => ({
  keys: [] as string[],
  send: vi.fn(async (_payload: SentMail) => ({
    data: { id: "email_test" } as { id: string } | null,
    error: null as { message: string; name: string } | null,
  })),
}));

vi.mock("resend", () => ({
  Resend: class {
    constructor(key: string) {
      resend.keys.push(key);
    }
    emails = { send: resend.send };
  },
}));

const apiKey = "re_test_not_a_real_key";
const from = "Dash Cloud <login@example.com>";
const message = {
  to: "ada@example.com",
  url: "https://dev.dash.io/api/better-auth/magic-link/verify?token=abc&callbackURL=%2Faccount%2F",
  code: "046128",
};

afterEach(() => {
  resend.keys.length = 0;
  resend.send.mockClear();
  delete process.env.RESEND_API_KEY;
  delete process.env.AUTH_EMAIL_FROM;
});

describe("sendPasswordlessEmail", () => {
  test("sends the link and the code through Resend", async () => {
    process.env.RESEND_API_KEY = apiKey;
    process.env.AUTH_EMAIL_FROM = `  ${from}  `;

    await sendPasswordlessEmail(message);

    expect(resend.keys).toEqual([apiKey]);
    expect(resend.send).toHaveBeenCalledOnce();
    const payload = resend.send.mock.calls[0]?.[0];
    if (!payload) throw new Error("Resend was not called.");
    expect(payload.from).toBe(from);
    expect(payload.to).toBe(message.to);
    expect(payload.subject).toBe("Sign in to Dash Cloud");
    expect(payload.text).toContain(message.url);
    expect(payload.text).toContain(message.code);
    expect(payload.html).toContain("callbackURL=%2Faccount%2F");
    expect(JSON.stringify(payload)).not.toContain(apiKey);
  });

  test("a missing key fails at send time and does not call Resend", async () => {
    process.env.AUTH_EMAIL_FROM = from;

    await expect(sendPasswordlessEmail(message)).rejects.toThrow("RESEND_API_KEY is not set.");
    expect(resend.keys).toEqual([]);
    expect(resend.send).not.toHaveBeenCalled();
  });

  test("a missing sender fails at send time", async () => {
    process.env.RESEND_API_KEY = apiKey;

    await expect(sendPasswordlessEmail(message)).rejects.toThrow("AUTH_EMAIL_FROM is not set.");
    expect(resend.send).not.toHaveBeenCalled();
  });

  test("a sender with a line break is refused", async () => {
    process.env.RESEND_API_KEY = apiKey;
    process.env.AUTH_EMAIL_FROM = "bad\nlogin@example.com";

    await expect(sendPasswordlessEmail(message)).rejects.toThrow(
      "AUTH_EMAIL_FROM must be an email address.",
    );
  });

  test("a Resend refusal does not include the key", async () => {
    process.env.RESEND_API_KEY = apiKey;
    process.env.AUTH_EMAIL_FROM = from;
    resend.send.mockResolvedValueOnce({
      data: null,
      error: { message: "The domain is not verified.", name: "validation_error" },
    });

    await expect(sendPasswordlessEmail(message)).rejects.toThrow(
      "Resend refused the email: The domain is not verified.",
    );
  });
});
