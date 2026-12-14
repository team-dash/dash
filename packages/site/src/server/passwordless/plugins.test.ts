import { describe, expect, test } from "vitest";
import {
  EMAIL_OTP_ATTEMPTS,
  EMAIL_OTP_EXPIRES_SECONDS,
  EMAIL_OTP_LIMIT,
  MAGIC_LINK_EXPIRES_SECONDS,
  MAGIC_LINK_LIMIT,
} from "./config";
import { createPasswordlessPlugins } from "./plugins";

describe("passwordless plugins", () => {
  test("wires the magic link, the email code, and the Next.js cookie plugin", () => {
    const plugins = createPasswordlessPlugins({
      sendMagicLink: async () => undefined,
      sendVerificationOTP: async () => undefined,
    });

    expect(plugins.map((plugin) => plugin.id)).toEqual(["magic-link", "email-otp", "next-cookies"]);
    expect(plugins[0]).toMatchObject({
      options: {
        expiresIn: MAGIC_LINK_EXPIRES_SECONDS,
        disableSignUp: true,
        storeToken: "hashed",
        rateLimit: MAGIC_LINK_LIMIT,
      },
    });
    expect(plugins[1]).toMatchObject({
      options: {
        expiresIn: EMAIL_OTP_EXPIRES_SECONDS,
        otpLength: 6,
        disableSignUp: true,
        allowedAttempts: EMAIL_OTP_ATTEMPTS,
        storeOTP: "hashed",
        rateLimit: EMAIL_OTP_LIMIT,
      },
    });
  });
});
