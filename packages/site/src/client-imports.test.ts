import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, test } from "vitest";

const srcRoot = new URL("./", import.meta.url);

const FORBIDDEN =
  /from\s*["'](node:[^"']+|mongodb(?:\/[^"']*)?|better-auth\/adapters(?:\/[^"']*)?|better-auth\/plugins(?:\/[^"']*)?|@dash\/adapter-[^"']+)["']/g;

function filesIn(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "api") continue;
      found.push(...filesIn(path));
      continue;
    }
    if (!path.endsWith(".ts") && !path.endsWith(".tsx")) continue;
    if (path.endsWith(".test.ts") || path.endsWith(".test.tsx")) continue;
    found.push(path);
  }
  return found;
}

/** Client modules and the shared lib. Server actions stay in `src/server`. */
function clientFiles(): string[] {
  const components = filesIn(new URL("./components/", srcRoot).pathname);
  const lib = filesIn(new URL("./lib/", srcRoot).pathname);
  const app = filesIn(new URL("./app/", srcRoot).pathname).filter((path) =>
    readFileSync(path, "utf8").includes('"use client"'),
  );
  return [...components, ...lib, ...app];
}

describe("site client imports", () => {
  test("keeps the database adapter and Node.js modules out of the browser", () => {
    const hits: string[] = [];
    for (const file of clientFiles()) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(FORBIDDEN)) {
        hits.push(`${relative(srcRoot.pathname, file).split(sep).join("/")} imports ${match[1]}`);
      }
    }
    expect(hits).toEqual([]);
  });
});
