import { describe, expect, test } from "vitest";
import { safeLoginPath } from "./login-next";

describe("safeLoginPath", () => {
  test("keeps a consent path and refuses every other path", () => {
    expect(safeLoginPath("/cloud/oauth/authorize/?client_id=abc")).toBe(
      "/cloud/oauth/authorize/?client_id=abc",
    );
    expect(
      safeLoginPath(
        "/cloud/oauth/authorize/?redirect_uri=https%3A%2F%2Fchatgpt.com%2Fconnector_platform_oauth_redirect",
      ),
    ).toBe(
      "/cloud/oauth/authorize/?redirect_uri=https%3A%2F%2Fchatgpt.com%2Fconnector_platform_oauth_redirect",
    );
    expect(safeLoginPath("/account/")).toBe("/account/");
    expect(safeLoginPath("https://evil.example/")).toBe("/account/");
    expect(safeLoginPath("//evil.example")).toBe("/account/");
    expect(safeLoginPath("/cloud/oauth/authorize/../account/")).toBe("/account/");
    expect(safeLoginPath("/cloud/oauth/authorize/%2e%2e/")).toBe("/account/");
  });
});
