import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { dropTestDatabase, useTestDatabase } from "../test-db";
import { resetPasswordlessAuthForTests } from "./auth";
import { handleBetterAuth } from "./handler";

const origin = "http://localhost:3001";

beforeEach(() => {
  useTestDatabase();
  resetPasswordlessAuthForTests();
  process.env.AUTH_PASSWORDLESS = "true";
  process.env.BETTER_AUTH_SECRET = "unit-test-secret-with-32-characters";
});

afterEach(async () => {
  await dropTestDatabase();
  resetPasswordlessAuthForTests();
  delete process.env.AUTH_PASSWORDLESS;
  delete process.env.BETTER_AUTH_SECRET;
});

describe("public code check rate limit", () => {
  test("stops the fourth code check in a minute", async () => {
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const response = await handleBetterAuth(
        new Request(`${origin}/api/better-auth/sign-in/email-otp`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin,
            host: "localhost:3001",
          },
          body: JSON.stringify({ email: "ada@example.com", otp: "000000" }),
        }),
      );
      statuses.push(response.status);
    }
    expect(statuses.slice(0, 3).every((status) => status !== 429)).toBe(true);
    expect(statuses[3]).toBe(429);
  });
});
