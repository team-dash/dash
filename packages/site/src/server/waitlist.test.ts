import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getDb, WAITLIST_MAX, waitlist } from "./db";
import { dropTestDatabase, useTestDatabase } from "./test-db";
import { joinWaitlist, WAITLIST_RATE_LIMITED, WAITLIST_SUCCESS } from "./waitlist";
import { waitlistAction } from "./waitlist-actions";

const next = vi.hoisted(() => {
  const headers = new Map<string, string>();
  return { headers };
});

vi.mock("next/headers", () => ({
  headers: async () => ({
    get: (name: string) => next.headers.get(name) ?? null,
  }),
}));

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

beforeEach(() => {
  next.headers.clear();
  next.headers.set("x-forwarded-for", "203.0.113.10");
  useTestDatabase();
});
afterEach(dropTestDatabase);

describe("joinWaitlist", () => {
  test("stores a pending row with a normalized email and the optional fields", async () => {
    const result = await joinWaitlist(
      {
        email: "  Ada@Example.COM ",
        name: " Ada Lovelace ",
        company: " Analytical Engines ",
        note: " Need a workspace. ",
      },
      "203.0.113.10",
    );

    expect(result).toEqual({ ok: true, message: WAITLIST_SUCCESS });
    const row = await waitlist(await getDb()).findOne({ email: "ada@example.com" });
    expect(row).toMatchObject({
      email: "ada@example.com",
      name: "Ada Lovelace",
      company: "Analytical Engines",
      note: "Need a workspace.",
      status: "pending",
    });
    expect(row?.createdAt).toBeInstanceOf(Date);
  });

  test("refuses a missing email, a bad email, and a field that is too long", async () => {
    expect(await joinWaitlist({ email: "" }, "203.0.113.20")).toMatchObject({
      ok: false,
      message: "Enter your email.",
    });
    expect(await joinWaitlist({ email: "not-an-email" }, "203.0.113.21")).toMatchObject({
      ok: false,
      message: "Enter a valid email address.",
    });
    expect(
      await joinWaitlist({ email: `${"a".repeat(250)}@example.com` }, "203.0.113.22"),
    ).toMatchObject({
      ok: false,
      message: "Use a shorter email address.",
    });
    expect(
      await joinWaitlist({ email: "ada@example.com", name: "a".repeat(81) }, "203.0.113.23"),
    ).toMatchObject({
      ok: false,
      message: "Use 80 or fewer characters for your name.",
    });
    expect(
      await joinWaitlist({ email: "ada@example.com", company: "a".repeat(81) }, "203.0.113.24"),
    ).toMatchObject({
      ok: false,
      message: "Use 80 or fewer characters for the company name.",
    });
    expect(
      await joinWaitlist({ email: "ada@example.com", note: "a".repeat(501) }, "203.0.113.25"),
    ).toMatchObject({
      ok: false,
      message: "Use 500 or fewer characters for the note.",
    });
    expect(await waitlist(await getDb()).countDocuments()).toBe(0);
  });

  test("keeps one row for the same email and returns the same success message", async () => {
    const first = await joinWaitlist({ email: "ada@example.com", name: "Ada" }, "203.0.113.10");
    const second = await joinWaitlist(
      { email: " ADA@example.com ", company: "Other" },
      "203.0.113.11",
    );

    expect(first).toEqual({ ok: true, message: WAITLIST_SUCCESS });
    expect(second).toEqual(first);
    expect(await waitlist(await getDb()).countDocuments()).toBe(1);
    expect(await waitlist(await getDb()).findOne({ email: "ada@example.com" })).toMatchObject({
      name: "Ada",
    });
  });

  test("keeps one row when two submits for the same email race", async () => {
    const results = await Promise.all([
      joinWaitlist({ email: "race@example.com", name: "First" }, "203.0.113.60"),
      joinWaitlist({ email: "RACE@example.com", name: "Second" }, "203.0.113.61"),
    ]);

    expect(results).toEqual([
      { ok: true, message: WAITLIST_SUCCESS },
      { ok: true, message: WAITLIST_SUCCESS },
    ]);
    expect(await waitlist(await getDb()).countDocuments()).toBe(1);
  });

  test("counts an invalid submit toward the address limit", async () => {
    for (let attempt = 0; attempt < WAITLIST_MAX; attempt += 1) {
      expect(await joinWaitlist({ email: "not-an-email" }, "203.0.113.10")).toMatchObject({
        ok: false,
        message: "Enter a valid email address.",
      });
    }

    expect(await joinWaitlist({ email: "late@example.com" }, "203.0.113.10")).toEqual({
      ok: false,
      message: WAITLIST_RATE_LIMITED,
    });
    expect(await waitlist(await getDb()).countDocuments()).toBe(0);
  });

  test("stops further submits from the same address after the limit", async () => {
    for (let attempt = 0; attempt < WAITLIST_MAX; attempt += 1) {
      const result = await joinWaitlist({ email: `person${attempt}@example.com` }, "203.0.113.10");
      expect(result.ok).toBe(true);
    }

    expect(await joinWaitlist({ email: "late@example.com" }, "203.0.113.10")).toEqual({
      ok: false,
      message: WAITLIST_RATE_LIMITED,
    });
    expect(await waitlist(await getDb()).countDocuments()).toBe(WAITLIST_MAX);

    const other = await joinWaitlist({ email: "other@example.com" }, "203.0.113.11");
    expect(other).toEqual({ ok: true, message: WAITLIST_SUCCESS });
  });
});

describe("waitlistAction", () => {
  test("returns the same success message for a new email and a known email", async () => {
    const first = await waitlistAction({}, form({ email: "ada@example.com" }));
    const second = await waitlistAction({}, form({ email: "ADA@example.com" }));

    expect(first).toEqual({ message: WAITLIST_SUCCESS });
    expect(second).toEqual(first);
  });

  test("rate limits waitlist submits from the same forwarded address", async () => {
    for (let attempt = 0; attempt < WAITLIST_MAX; attempt += 1) {
      const state = await waitlistAction({}, form({ email: `person${attempt}@example.com` }));
      expect(state.message).toBe(WAITLIST_SUCCESS);
    }

    const limited = await waitlistAction({}, form({ email: "late@example.com" }));
    expect(limited.error).toBe(WAITLIST_RATE_LIMITED);
    expect(await waitlist(await getDb()).countDocuments()).toBe(WAITLIST_MAX);
  });

  test("keeps the rate limit when a client changes the first forwarded hop", async () => {
    next.headers.set("cf-connecting-ip", "203.0.113.40");
    for (let attempt = 0; attempt < WAITLIST_MAX; attempt += 1) {
      next.headers.set("x-forwarded-for", `198.51.100.${attempt}, 203.0.113.40`);
      const state = await waitlistAction({}, form({ email: `spoof${attempt}@example.com` }));
      expect(state.message).toBe(WAITLIST_SUCCESS);
    }

    next.headers.set("x-forwarded-for", "198.51.100.99, 203.0.113.40");
    const limited = await waitlistAction({}, form({ email: "late-spoof@example.com" }));
    expect(limited.error).toBe(WAITLIST_RATE_LIMITED);
    expect(await waitlist(await getDb()).countDocuments()).toBe(WAITLIST_MAX);
  });

  test("uses the last forwarded hop when Cloudflare sends no connecting address", async () => {
    for (let attempt = 0; attempt < WAITLIST_MAX; attempt += 1) {
      next.headers.set("x-forwarded-for", `198.51.100.${attempt}, 203.0.113.50`);
      const state = await waitlistAction({}, form({ email: `hop${attempt}@example.com` }));
      expect(state.message).toBe(WAITLIST_SUCCESS);
    }

    next.headers.set("x-forwarded-for", "198.51.100.99, 203.0.113.50");
    const limited = await waitlistAction({}, form({ email: "late-hop@example.com" }));
    expect(limited.error).toBe(WAITLIST_RATE_LIMITED);
    expect(await waitlist(await getDb()).countDocuments()).toBe(WAITLIST_MAX);
  });
});
