import { existsSync } from "node:fs";
import { dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const webSrc = fileURLToPath(new URL("../../packages/web/src/", import.meta.url));

function fileCandidates(base) {
  return [base, `${base}.ts`, `${base}.tsx`, `${base}.mjs`, `${base}.js`, pathResolve(base, "index.ts")];
}

function firstExisting(candidates) {
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("~/")) {
    const hit = firstExisting(fileCandidates(pathResolve(webSrc, specifier.slice(2))));
    if (!hit) {
      throw new Error(`Cannot resolve ${specifier}`);
    }
    return nextResolve(pathToFileURL(hit).href, context);
  }
  if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file:")) {
    const base = pathResolve(dirname(fileURLToPath(context.parentURL)), specifier);
    const hit = firstExisting(fileCandidates(base));
    if (hit) return nextResolve(pathToFileURL(hit).href, context);
  }
  return nextResolve(specifier, context);
}
