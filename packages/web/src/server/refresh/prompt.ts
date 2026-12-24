import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DATA_MANAGER_PROMPT_VERSION = "2";

export function dataManagerPromptText(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const path = resolve(here, "../../../../../docs/agents/data-manager-prompt.md");
  try {
    return readFileSync(path, "utf8");
  } catch {
    return `Data Manager prompt version ${DATA_MANAGER_PROMPT_VERSION}.`;
  }
}
