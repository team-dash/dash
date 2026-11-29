import { describe, expect, it } from "vitest";
import { defaultParseSearch } from "@tanstack/react-router";
import { datasetUrl } from "./dataset-links.ts";

describe("dataset links", () => {
  it.each(["123e4567", "personal:abc"])("keeps workspace %s a string when the router reads the link", (workspaceId) => {
    const url = new URL(datasetUrl("https://dash.example.com", { id: "ds1", workspaceId }));
    expect(defaultParseSearch(url.search)).toEqual({ workspace: workspaceId, dataset: "ds1" });
    expect(url.pathname).toBe("/datasets");
  });
});