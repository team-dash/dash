import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ANALYST_TOOLS, MANAGEMENT_TOOLS } from "./roles.ts";

const repoRoot = new URL("../../../../../", import.meta.url);
const registerTools = readFileSync(new URL("./register-tools.ts", import.meta.url), "utf8");
const guide = readFileSync(new URL("docs/agents/refresh-tools.md", repoRoot), "utf8");
const prompt = readFileSync(new URL("docs/agents/data-manager-prompt.md", repoRoot), "utf8");
const cost = readFileSync(new URL("docs/refresh/operating-cost-assessment.md", repoRoot), "utf8");

const ERROR_CODES = [
  "not_found",
  "invalid_request",
  "schema_failed",
  "forbidden",
  "role_forbidden",
  "schedule_invalid",
  "refresh_disabled",
  "rate_limited",
  "schema_drift",
  "credential_revoked",
  "refresh_timeout",
  "refresh_partial",
  "refresh_failed",
  "unauthenticated",
  "scan_failed",
] as const;

const COST_CITATIONS = [
  { cite: "packages/web/src/server/refresh/queue.ts:22", token: "30" },
  { cite: "packages/web/src/server/refresh/queue.ts:21", token: "1" },
  { cite: "packages/web/src/server/db-collections.ts:184", token: "refresh_jobs_v2" },
  { cite: "packages/web/src/server/db-collections.ts:192", token: "refresh_jobs_v2" },
  { cite: "packages/web/src/server/db-collections.ts:200", token: "refresh_jobs_v2" },
  { cite: "packages/web/src/server/refresh/schedule.ts:1", token: "15" },
  { cite: "packages/core/src/dataset.ts:7", token: "100_000" },
  { cite: "packages/web/src/server/refresh/snapshots-data.ts:12", token: "3" },
  { cite: "packages/web/src/server/refresh/snapshots.ts:6", token: "90" },
] as const;

function registeredTools(): string[] {
  return [...registerTools.matchAll(/registerTool\(\s*"([^"]+)"/g)].map((match) => match[1]!);
}

function toolSection(name: string): string {
  const start = guide.indexOf(`### ${name}`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  const next = guide.indexOf("\n### ", start + 4);
  return next === -1 ? guide.slice(start) : guide.slice(start, next);
}

function inputFields(tool: string): string[] {
  const start = registerTools.indexOf(`"${tool}"`);
  expect(start, tool).toBeGreaterThanOrEqual(0);
  const block = registerTools.slice(start, registerTools.indexOf("async", start));
  const schema = block.match(/inputSchema:\s*z\.object\(\{([\s\S]*?)\}\)/);
  if (!schema) return [];
  return [...schema[1]!.matchAll(/^\s*([A-Za-z][A-Za-z0-9]*)\s*:/gm)].map((match) => match[1]!);
}

describe("refresh tool docs", () => {
  it("lists every registered refresh tool in the agent guide", () => {
    const tools = [...new Set([...registeredTools(), ...ANALYST_TOOLS, ...MANAGEMENT_TOOLS])];
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      expect(guide, tool).toContain(`### ${tool}`);
      expect(prompt, tool).toContain(tool);
    }
  });

  it("lists every registered input field in the agent guide", () => {
    for (const tool of registeredTools()) {
      const section = toolSection(tool);
      for (const field of inputFields(tool)) {
        expect(section, `${tool}.${field}`).toContain(`\`${field}\``);
      }
    }
  });

  it("lists every refresh error code in the agent guide and the prompt", () => {
    for (const code of ERROR_CODES) {
      expect(guide, code).toContain(`\`${code}\``);
      expect(prompt, code).toContain(`\`${code}\``);
    }
  });

  it("cites the cost limits at the source lines", () => {
    for (const row of COST_CITATIONS) {
      expect(cost, row.cite).toContain(row.cite);
      const [file, lineText] = row.cite.split(":");
      const line = readFileSync(new URL(file!, repoRoot), "utf8").split("\n")[Number(lineText) - 1] ?? "";
      expect(line, row.cite).toContain(row.token);
    }
    expect(cost).toContain("1 for one workspace, 1 for one dataset, and 1 for one source");
  });
});
