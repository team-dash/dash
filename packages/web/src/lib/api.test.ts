import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./api.ts";

describe("api errors", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads the message from a schema failure body", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        Response.json(
          { ok: false, code: "schema_failed", message: "Dash could not read the source schema." },
          { status: 502 },
        ),
    );
    await expect(api("/api/data-sources/source/schema")).rejects.toMatchObject({
      status: 502,
      message: "Dash could not read the source schema.",
    });
  });
});
