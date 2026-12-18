import { describe, expect, it } from "vitest";
import type { McpServer } from "@modelcontextprotocol/server";
import type { z } from "zod";
import { registerMergeTools } from "./register-tools.ts";
import type { MergeTools } from "./tools.ts";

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
  registerMergeTools(server as unknown as McpServer, {
    canWrite: true,
    origin: "https://example.test",
    workspaceId: "workspace",
    userId: "user",
    tools: {} as MergeTools,
  });
  return recorded;
}

function textOf(tool: RecordedTool | undefined): string {
  return JSON.stringify({ description: tool?.description, input: tool?.input, output: tool?.output });
}

describe("published merge tool schemas", () => {
  const tools = publishedTools();

  it("publishes the engine, the cap, and the fallback on propose_merge", () => {
    const propose = tools.find((tool) => tool.name === "propose_merge");
    const text = textOf(propose);
    expect(text).toContain("\"engine\"");
    expect(text).toContain("10000");
    expect(text).toContain("100000");
    expect(text).toContain("engineFallback");
    expect(text).toContain("\"truncated\"");
    expect(text).toContain("\"quality\"");
    expect(text).toContain("\"guard\"");
    expect(text).toContain("fanOut");
  });

  it("publishes union steps, key coercion, and the fan-out guard", () => {
    const propose = tools.find((tool) => tool.name === "propose_merge");
    const text = textOf(propose);
    expect(text).toContain("\"union\"");
    expect(text).toContain("\"keyCoercion\"");
    expect(text).toContain("10.50");
    expect(text).toContain("maxRatio");
    expect(propose?.description).toContain("\"op\":\"union\"");
    expect(propose?.description).toContain("\"engine\":\"duckdb\"");
  });

  it("returns engine and quality from the run_merge output schema", () => {
    const run = tools.find((tool) => tool.name === "run_merge");
    const text = textOf(run);
    expect(text).toContain("\"engine\"");
    expect(text).toContain("engineFallback");
    expect(text).toContain("\"truncated\"");
    expect(text).toContain("\"quality\"");
    expect(text).toContain("fan_out_guard");
    expect(text).toContain("confirmation_required");
  });
});
