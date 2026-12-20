import { describe, expect, it } from "vitest";
import type { McpServer } from "@modelcontextprotocol/server";
import type { z } from "zod";
import { registerRefreshTools } from "./refresh-tools.ts";

interface RecordedTool {
  name: string;
  description: string;
  input: unknown;
  output?: unknown;
}

function publishedTools(): RecordedTool[] {
  const recorded: RecordedTool[] = [];
  const server = {
    registerTool(name: string, config: { description?: string; inputSchema?: z.ZodType; outputSchema?: z.ZodType }) {
      recorded.push({
        name,
        description: config.description ?? "",
        input: config.inputSchema?.toJSONSchema(),
        output: config.outputSchema?.toJSONSchema(),
      });
    },
  };
  registerRefreshTools(server as unknown as McpServer, {
    canWrite: true,
    workspaceId: "workspace",
    userId: "user",
    canManage: true,
    role: "owner",
    scopes: ["read", "write", "mcp"],
    via: "session",
    access: { workspaceId: "workspace", includeUnowned: false },
  });
  return recorded;
}

describe("published refresh tool schemas", () => {
  const tools = publishedTools();

  it("publishes input, output, and stable errors for each refresh tool", () => {
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "approve_refresh_recipe",
      "cancel_refresh",
      "get_refresh_status",
      "refresh_dataset",
    ]);
    for (const tool of tools) {
      const text = JSON.stringify(tool);
      expect(tool.input).toBeTruthy();
      expect(tool.output).toBeTruthy();
      expect(tool.description).toContain("ok false");
      expect(tool.description).toContain("code");
      expect(tool.description).toContain("Example:");
      expect(text).toContain("not_found");
    }
  });

  it("names the refresh error codes on refresh_dataset", () => {
    const refresh = tools.find((tool) => tool.name === "refresh_dataset");
    expect(refresh?.description).toContain("refresh_approval_required");
    expect(refresh?.description).toContain("refresh_reapproval_required");
    expect(refresh?.description).toContain("refresh_disabled");
    expect(refresh?.description).toContain("refresh_sensitive");
  });
});
