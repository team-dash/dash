import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const srcRoot = new URL("./", import.meta.url);

/** UI modules that Vite can place in the browser bundle. */
const CLIENT_DIRS = ["components", "lib", "mcp-app", "routes"];

const SERVER_ONLY = String.raw`@dash\/adapter-[^"']+|node:[^"']+|@duckdb\/[^"']+|duckdb`;
const FORBIDDEN = new RegExp(
  String.raw`(?:^|\n)\s*(?:import|export)[\s\S]*?\sfrom\s*["'](${SERVER_ONLY})["']|(?:^|\n)\s*import\s*["'](${SERVER_ONLY})["']|(?:^|\n)\s*import\s*\(\s*["'](${SERVER_ONLY})["']|(?:^|\n)\s*require\s*\(\s*["'](${SERVER_ONLY})["']`,
  "g",
);

function clientFiles(): string[] {
  const files: string[] = [new URL("./router.tsx", srcRoot).pathname];
  for (const dir of CLIENT_DIRS) {
    collect(new URL(`./${dir}/`, srcRoot).pathname, files);
  }
  return files.filter(isClientSource);
}

function collect(dir: string, files: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      collect(path, files);
      continue;
    }
    files.push(path);
  }
}

function isClientSource(path: string): boolean {
  if (!path.endsWith(".ts") && !path.endsWith(".tsx")) {
    return false;
  }
  if (path.endsWith(".test.ts") || path.endsWith(".test.tsx") || path.endsWith(".spec.ts")) {
    return false;
  }
  const rel = relative(srcRoot.pathname, path).split(sep).join("/");
  if (rel.startsWith("routes/api/")) {
    return false;
  }
  // Server route modules have no React component. The client bundle does not run them.
  if (rel.startsWith("routes/") && path.endsWith(".ts")) {
    return false;
  }
  return true;
}

function forbiddenImports(source: string): string[] {
  const found = new Set<string>();
  for (const match of source.matchAll(FORBIDDEN)) {
    const specifier = match[1] ?? match[2] ?? match[3] ?? match[4];
    if (specifier) {
      found.add(specifier);
    }
  }
  return [...found];
}

describe("client imports", () => {
  it("keeps adapter packages and Node.js modules out of the browser", () => {
    const hits: string[] = [];
    for (const file of clientFiles()) {
      const source = readFileSync(file, "utf8");
      for (const specifier of forbiddenImports(source)) {
        hits.push(`${relative(srcRoot.pathname, file)} imports ${specifier}`);
      }
    }
    expect(hits).toEqual([]);
  });
});
