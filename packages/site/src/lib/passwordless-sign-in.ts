import { authClient } from "./auth-client";
import { PASSWORDLESS_FINISH_PATH } from "./passwordless";

/** Checks the code, then asks Dash to open a session. */
export async function signInWithEmailCode(email: string, otp: string): Promise<void> {
  const result = await authClient.signIn.emailOtp({ email, otp });
  if (result.error) throw new Error("The code is not valid, or it expired.");
  const response = await fetch(PASSWORDLESS_FINISH_PATH, {
    method: "POST",
    credentials: "include",
  });
  if (!response.ok) throw new Error("The sign-in did not complete.");
}
