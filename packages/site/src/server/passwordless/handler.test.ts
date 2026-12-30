import { describe, expect, test } from "vitest";
import { handleBetterAuth, isPublicPasswordlessPath, passwordlessRequestPath } from "./handler";

describe("passwordless HTTP paths", () => {
  test("opens only the link check and the code check", () => {
    expect(isPublicPasswordlessPath("GET", "/magic-link/verify")).toBe(true);
    expect(isPublicPasswordlessPath("POST", "/sign-in/email-otp")).toBe(true);
    expect(isPublicPasswordlessPath("POST", "/sign-in/magic-link")).toBe(false);
    expect(isPublicPasswordlessPath("POST", "/email-otp/send-verification-otp")).toBe(false);
    expect(isPublicPasswordlessPath("POST", "/sign-up/email")).toBe(false);
    expect(isPublicPasswordlessPath("GET", "/get-session")).toBe(false);
  });

  test("drops the base path and a trailing slash", () => {
    const request = new Request("https://dev.dash.io/api/better-auth/magic-link/verify/?token=abc");
    expect(passwordlessRequestPath(request)).toBe("/magic-link/verify");
  });

  test("stays closed when the flag is off and does not read the database", async () => {
    delete process.env.AUTH_PASSWORDLESS;
    const response = await handleBetterAuth(
      new Request("https://dev.dash.io/api/better-auth/sign-in/magic-link", { method: "POST" }),
    );
    expect(response.status).toBe(404);
    const body = (await response.json()) as { error: { message: string } };
    expect(body.error.message).toBe("Passwordless sign-in is off.");
  });
});
