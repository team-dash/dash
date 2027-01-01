import { describe, expect, it } from "vitest";
import { linkTokenFromHash } from "./invitation.ts";

const token = "Zm9vYmFyYmF6cXV4LXF1dXhfY29yZ2U";

describe("invitation links", () => {
  it("reads the token back from location.hash", () => {
    const url = new URL(`https://dev.dash.io/invite#${token}`);
    expect(linkTokenFromHash(url.hash)).toBe(token);
    expect(linkTokenFromHash(token)).toBe(token);
  });

  it("rejects a missing or malformed fragment", () => {
    expect(linkTokenFromHash("")).toBeNull();
    expect(linkTokenFromHash("#")).toBeNull();
    expect(linkTokenFromHash("#short")).toBeNull();
    expect(linkTokenFromHash(`#${token}&x=1`)).toBeNull();
    expect(linkTokenFromHash(`#${"a".repeat(201)}`)).toBeNull();
  });
});
