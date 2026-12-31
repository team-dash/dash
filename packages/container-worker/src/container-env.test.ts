import { describe, expect, it } from "vitest";
import {
  CONTAINER_PORT,
  containerBlockedReason,
  containerEnv,
  forwardToContainer,
  pinClientAddress,
  mongoUriConfigured,
  secretConfigured,
} from "./container-env.ts";

describe("containerEnv", () => {
  it("points the server at the container port and forwards the MongoDB URI", () => {
    const env = containerEnv({
      DASH_SECRET: "a-real-secret",
      MONGODB_URI: " mongodb://user:pass@db.example.net/dash ",
    });
    expect(env.PORT).toBe(String(CONTAINER_PORT));
    expect(env.NITRO_PORT).toBe(String(CONTAINER_PORT));
    expect(env.HOST).toBe("0.0.0.0");
    expect(env.NITRO_HOST).toBe("0.0.0.0");
    expect(env.NODE_ENV).toBe("production");
    expect(env.DASH_DATABASE_PATH).toBeUndefined();
    expect(env.MONGODB_URI).toBe("mongodb://user:pass@db.example.net/dash");
    expect(env.DASH_SECRET).toBe("a-real-secret");
    expect(env.DEMO_ENVIRONMENT).toBe("false");
    expect(env.DASH_REFRESH_EXECUTION).toBeUndefined();
    expect(env.DASH_CLOUD_GATEWAY).toBeUndefined();
    expect(env.DASH_CLOUD_GATEWAY_SECRET).toBeUndefined();
  });

  it("forwards the gateway switch and secret only when the operator sets them", () => {
    const env = containerEnv({
      DASH_CLOUD_GATEWAY: "true",
      DASH_CLOUD_GATEWAY_SECRET: " gateway-secret-value-32bytes-min ",
    });
    expect(env.DASH_CLOUD_GATEWAY).toBe("true");
    expect(env.DASH_CLOUD_GATEWAY_SECRET).toBe("gateway-secret-value-32bytes-min");
    expect(containerEnv({ DASH_CLOUD_GATEWAY: "TRUE" }).DASH_CLOUD_GATEWAY).toBe("true");
    expect(containerEnv({ DASH_CLOUD_GATEWAY: "false" }).DASH_CLOUD_GATEWAY).toBeUndefined();
  });

  it("forwards the refresh execution var only for 1 or true", () => {
    expect(containerEnv({ DASH_REFRESH_EXECUTION: "true" }).DASH_REFRESH_EXECUTION).toBe("true");
    expect(containerEnv({ DASH_REFRESH_EXECUTION: "1" }).DASH_REFRESH_EXECUTION).toBe("1");
    expect(containerEnv({ DASH_REFRESH_EXECUTION: "TRUE" }).DASH_REFRESH_EXECUTION).toBeUndefined();
    expect(containerEnv({ DASH_REFRESH_EXECUTION: "false" }).DASH_REFRESH_EXECUTION).toBeUndefined();
    expect(containerEnv({ DASH_REFRESH_EXECUTION: "yes" }).DASH_REFRESH_EXECUTION).toBeUndefined();
    expect(containerEnv({ DASH_REFRESH_EXECUTION: "" }).DASH_REFRESH_EXECUTION).toBeUndefined();
    expect(containerEnv({ DASH_REFRESH_EXECUTION: " true " }).DASH_REFRESH_EXECUTION).toBeUndefined();
    expect(containerEnv({}).DASH_REFRESH_EXECUTION).toBeUndefined();
    expect(
      containerEnv({ DEMO_ENVIRONMENT: "false", DASH_REFRESH_EXECUTION: "true" }).DASH_REFRESH_EXECUTION,
    ).toBe("true");
  });

  it("forwards the settings of the server, and leaves out an empty one", () => {
    const env = { DASH_MULTI_TENANCY: "true", RESEND_API_KEY: " key ", DASH_SCHEDULER: "" };
    expect(containerEnv(env)).toMatchObject({ DASH_MULTI_TENANCY: "true", RESEND_API_KEY: "key" });
    expect(containerEnv(env)).not.toHaveProperty("DASH_SCHEDULER");
  });

  it("enables the demo environment only when the Worker var is true", () => {
    expect(containerEnv({ DASH_SECRET: "secret", DEMO_ENVIRONMENT: "true" }).DEMO_ENVIRONMENT).toBe(
      "true",
    );
    expect(containerEnv({ DASH_SECRET: "secret", DEMO_ENVIRONMENT: " TRUE " }).DEMO_ENVIRONMENT).toBe(
      "true",
    );
    expect(containerEnv({ DASH_SECRET: "secret", DEMO_ENVIRONMENT: "false" }).DEMO_ENVIRONMENT).toBe(
      "false",
    );
    expect(containerEnv({ DASH_SECRET: "secret", DEMO_ENVIRONMENT: "1" }).DEMO_ENVIRONMENT).toBe(
      "false",
    );
  });
});

describe("forwardToContainer", () => {
  it("overwrites a client-supplied container port and forwarded address", () => {
    const request = new Request("https://dev.dash.io/api/auth/me", {
      headers: {
        "cf-container-target-port": "22",
        "x-forwarded-proto": "http",
        "x-forwarded-host": "evil.example",
        "x-forwarded-for": "198.51.100.1",
        "cf-connecting-ip": "203.0.113.9",
      },
    });
    const forwarded = forwardToContainer(request);
    expect(forwarded.headers.get("cf-container-target-port")).toBe(String(CONTAINER_PORT));
    expect(forwarded.headers.get("x-forwarded-proto")).toBe("https");
    expect(forwarded.headers.get("x-forwarded-host")).toBe("dev.dash.io");
    expect(forwarded.headers.get("x-forwarded-for")).toBe("203.0.113.9");
    expect(new URL(forwarded.url).pathname).toBe("/api/auth/me");
  });
});

describe("pinClientAddress", () => {
  it("replaces a spoofed forwarded address with the Cloudflare client address", () => {
    const request = new Request("https://dev.dash.io/waitlist/", {
      headers: {
        "cf-connecting-ip": "203.0.113.9",
        "x-forwarded-for": "198.51.100.1, 203.0.113.9",
        "x-real-ip": "198.51.100.1",
      },
    });
    const pinned = pinClientAddress(request);
    expect(pinned.headers.get("cf-connecting-ip")).toBe("203.0.113.9");
    expect(pinned.headers.get("x-forwarded-for")).toBe("203.0.113.9");
    expect(pinned.headers.get("x-real-ip")).toBeNull();
  });

  it("drops client address headers when Cloudflare sends no connecting address", () => {
    const request = new Request("https://dev.dash.io/waitlist/", {
      headers: {
        "x-forwarded-for": "198.51.100.1",
        "x-real-ip": "198.51.100.1",
      },
    });
    const pinned = pinClientAddress(request);
    expect(pinned.headers.get("cf-connecting-ip")).toBeNull();
    expect(pinned.headers.get("x-forwarded-for")).toBeNull();
    expect(pinned.headers.get("x-real-ip")).toBeNull();
  });
});

describe("mongoUriConfigured", () => {
  it("accepts only a mongodb connection string", () => {
    expect(mongoUriConfigured(undefined)).toBe(false);
    expect(mongoUriConfigured("")).toBe(false);
    expect(mongoUriConfigured("  ")).toBe(false);
    expect(mongoUriConfigured("postgres://localhost/dash")).toBe(false);
    expect(mongoUriConfigured("mongodb://127.0.0.1:27017/dash")).toBe(true);
    expect(mongoUriConfigured("mongodb+srv://user:pass@cluster.example.net/dash")).toBe(true);
  });
});

describe("containerBlockedReason", () => {
  const uri = "mongodb://127.0.0.1:27017/dash";

  it("names the missing Worker secret", () => {
    expect(containerBlockedReason({})).toBe("DASH_SECRET is not configured");
    expect(containerBlockedReason({ DASH_SECRET: "a-real-secret" })).toBe(
      "MONGODB_URI is not configured",
    );
    const ready = { DASH_SECRET: "a-real-secret", MONGODB_URI: uri };
    expect(containerBlockedReason(ready)).toBe(undefined);
    const multi = { ...ready, DASH_MULTI_TENANCY: "true" };
    expect(containerBlockedReason(multi)).toBe("RESEND_API_KEY is not configured");
    expect(containerBlockedReason({ ...multi, RESEND_API_KEY: "key" })).toBe("AUTH_EMAIL_FROM is not configured");
    const email = { RESEND_API_KEY: "key", AUTH_EMAIL_FROM: "dash@example.com" };
    expect(containerBlockedReason({ ...multi, ...email })).toBe(undefined);
    expect(containerBlockedReason({ ...multi, ...email, DASH_CLOUD_GATEWAY: "true" })).toContain("DASH_CLOUD_GATEWAY");
  });
});

describe("secretConfigured", () => {
  it("rejects an empty or placeholder production secret", () => {
    expect(secretConfigured(undefined)).toBe(false);
    expect(secretConfigured("")).toBe(false);
    expect(secretConfigured("  ")).toBe(false);
    expect(secretConfigured("change-me-in-production")).toBe(false);
    expect(secretConfigured("  change-me-in-production  ")).toBe(false);
    expect(secretConfigured("a-real-secret")).toBe(true);
  });
});
