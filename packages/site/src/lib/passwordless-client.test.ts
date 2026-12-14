import { describe, expect, test, vi } from "vitest";
import { passwordlessClientPlugins } from "./auth-client";
import { PASSWORDLESS_FINISH_PATH } from "./passwordless";
import { signInWithEmailCode } from "./passwordless-sign-in";

describe("passwordless client", () => {
  test("registers the magic link plugin and the email code plugin", () => {
    expect(passwordlessClientPlugins.map((plugin) => plugin.id)).toEqual([
      "magic-link",
      "email-otp",
    ]);
  });

  test("checks the code, then opens the Dash Cloud session", async () => {
    const calls: Array<{ url: string; body: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, body: typeof init?.body === "string" ? init.body : "" });
        if (url.includes("/sign-in/email-otp")) {
          return new Response(
            JSON.stringify({ token: "session-token", user: { email: "ada@example.com" } }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          );
        }
        if (url === PASSWORDLESS_FINISH_PATH) {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response("not found", { status: 404 });
      }),
    );

    try {
      await signInWithEmailCode("ada@example.com", "046128");
    } finally {
      vi.unstubAllGlobals();
    }

    expect(calls[0]?.url).toContain("/api/better-auth/sign-in/email-otp");
    expect(calls[0]?.body).toContain("046128");
    expect(calls[0]?.body).toContain("ada@example.com");
    expect(calls[1]?.url).toBe(PASSWORDLESS_FINISH_PATH);
  });
});
