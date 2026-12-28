/** Byte store for instance backups. */
export interface BackupStore {
  readonly name: "memory" | "local" | "mongo" | "r2";
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | undefined>;
  delete(key: string): Promise<void>;
}

function copyBytes(bytes: Uint8Array): Uint8Array {
  return bytes.slice();
}

/** Memory store for tests. */
export class MemoryBackupStore implements BackupStore {
  readonly name = "memory" as const;
  readonly objects = new Map<string, Uint8Array>();

  async put(key: string, bytes: Uint8Array): Promise<void> {
    this.objects.set(key, copyBytes(bytes));
  }

  async get(key: string): Promise<Uint8Array | undefined> {
    const row = this.objects.get(key);
    return row ? copyBytes(row) : undefined;
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }
}

/** True when each R2 setting is present. This check does not create a bucket. */
export function r2BackupConfigured(env: {
  accountId?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  bucket?: string;
}): boolean {
  return Boolean(
    env.accountId?.trim() &&
      env.accessKeyId?.trim() &&
      env.secretAccessKey?.trim() &&
      env.bucket?.trim(),
  );
}
