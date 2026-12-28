import { readFileSync } from "node:fs";
import { CLOUD_MCP_ERROR_CODES, CLOUD_MCP_TOOLS } from "@dash/cloud";
import { describe, expect, test } from "vitest";

const guide = readFileSync(
  new URL("../../../../docs/agents/cloud-instance-tools.md", import.meta.url),
  "utf8",
);

describe("cloud MCP docs", () => {
  test("lists every Cloud MCP tool, input field, and error code", () => {
    for (const tool of CLOUD_MCP_TOOLS) {
      expect(guide, tool.name).toContain(`### ${tool.name}`);
      for (const field of Object.keys(tool.inputSchema.properties)) {
        expect(guide, `${tool.name}.${field}`).toContain(`\`${field}\``);
      }
    }
    for (const code of CLOUD_MCP_ERROR_CODES) {
      expect(guide, code).toContain(`\`${code}\``);
    }
  });
});
