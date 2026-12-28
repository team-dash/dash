import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import type { BackupStore } from "@dash/cloud";

function safeKey(key: string): string {
  const trimmed = key.replaceAll("\\", "/").replace(/^\/+/, "");
  if (!trimmed || trimmed.includes("..") || trimmed.includes("\0")) {
    throw new Error("The backup key is not valid.");
  }
  return trimmed;
}

/** Local file store for tests and a local process. */
export class LocalBackupStore implements BackupStore {
  readonly name = "local" as const;

  constructor(private readonly root: string) {}

  private pathFor(key: string): string {
    const root = resolve(this.root);
    const path = resolve(root, safeKey(key));
    if (path !== root && !path.startsWith(root + sep)) {
      throw new Error("The backup key is not valid.");
    }
    return path;
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    const path = this.pathFor(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }

  async get(key: string): Promise<Uint8Array | undefined> {
    try {
      return new Uint8Array(await readFile(this.pathFor(key)));
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    try {
      await unlink(this.pathFor(key));
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return;
      throw error;
    }
  }
}
