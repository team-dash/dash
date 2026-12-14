import { nextCookies } from "better-auth/next-js";
import { emailOTP, magicLink } from "better-auth/plugins";
import {
  EMAIL_OTP_ATTEMPTS,
  EMAIL_OTP_EXPIRES_SECONDS,
  EMAIL_OTP_LENGTH,
  EMAIL_OTP_LIMIT,
  MAGIC_LINK_EXPIRES_SECONDS,
  MAGIC_LINK_LIMIT,
} from "./config";

type SendLink = Parameters<typeof magicLink>[0]["sendMagicLink"];
type SendCode = Parameters<typeof emailOTP>[0]["sendVerificationOTP"];

/**
 * Builds the Better Auth plugins for a sign-in link and a sign-in code.
 * `nextCookies` must stay last so Next.js can store the short-lived cookie.
 */
export function createPasswordlessPlugins(send: {
  sendMagicLink: SendLink;
  sendVerificationOTP: SendCode;
}) {
  return [
    magicLink({
      sendMagicLink: send.sendMagicLink,
      expiresIn: MAGIC_LINK_EXPIRES_SECONDS,
      disableSignUp: true,
      rateLimit: MAGIC_LINK_LIMIT,
      storeToken: "hashed",
    }),
    emailOTP({
      sendVerificationOTP: send.sendVerificationOTP,
      otpLength: EMAIL_OTP_LENGTH,
      expiresIn: EMAIL_OTP_EXPIRES_SECONDS,
      disableSignUp: true,
      allowedAttempts: EMAIL_OTP_ATTEMPTS,
      storeOTP: "hashed",
      rateLimit: EMAIL_OTP_LIMIT,
    }),
    nextCookies(),
  ];
}
