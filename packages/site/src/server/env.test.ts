import { afterEach, describe, expect, it } from "vitest";
import { CloudNotConfiguredError, cloudMongoUri } from "./env";

describe("cloudMongoUri", () => {
  const previous = process.env.DASH_CLOUD_MONGODB_URI;

  afterEach(() => {
    if (previous === undefined) delete process.env.DASH_CLOUD_MONGODB_URI;
    else process.env.DASH_CLOUD_MONGODB_URI = previous;
  });

  it("returns the configured URI", () => {
    process.env.DASH_CLOUD_MONGODB_URI = " mongodb+srv://user:pass@cluster.example.net/dash_cloud ";
    expect(cloudMongoUri()).toBe("mongodb+srv://user:pass@cluster.example.net/dash_cloud");
  });

  it("rejects a missing URI", () => {
    delete process.env.DASH_CLOUD_MONGODB_URI;
    expect(() => cloudMongoUri()).toThrow(CloudNotConfiguredError);
  });

  it("rejects a URI that turns off TLS verification", () => {
    process.env.DASH_CLOUD_MONGODB_URI =
      "mongodb://user:pass@db.example.net/dash_cloud?tlsAllowInvalidCertificates=true&tlsInsecure=true";
    expect(() => cloudMongoUri()).toThrow(/TLS verification/);
  });
});
