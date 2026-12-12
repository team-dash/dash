import { open, readFile, rm, stat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const LOCK_PATH = "/tmp/dash-test-neo4j.lock";
const STALE_MS = 10 * 60 * 1000;

/**
 * Seed tests and adapter tests share one Neo4j database.
 * This lock makes one suite wait while the other suite runs.
 * The Neo4j adapter package has the same lock.
 */
export async function acquireNeo4jClusterLock(): Promise<() => Promise<void>> {
  const payload = `${process.pid}\n${Date.now()}\n`;
  for (;;) {
    try {
      const handle = await open(LOCK_PATH, "wx");
      await handle.writeFile(payload);
      await handle.close();
      return async () => {
        const current = await readFile(LOCK_PATH, "utf8").catch(() => "");
        if (current === payload) await rm(LOCK_PATH, { force: true });
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw error;
      const current = await readFile(LOCK_PATH, "utf8").catch(() => "");
      const [pidText, atText] = current.split("\n");
      const pid = Number(pidText);
      const at = Number(atText);
      let alive = false;
      if (Number.isInteger(pid) && pid > 0) {
        try {
          process.kill(pid, 0);
          alive = true;
        } catch (killError) {
          alive = (killError as NodeJS.ErrnoException).code === "EPERM";
        }
      }
      const info = await stat(LOCK_PATH).catch(() => undefined);
      const age = info ? Date.now() - info.mtimeMs : STALE_MS;
      const fresh = Number.isFinite(at) && Date.now() - at < STALE_MS;
      if (alive && fresh && age < STALE_MS) {
        await delay(200);
        continue;
      }
      await rm(LOCK_PATH, { force: true }).catch(() => undefined);
    }
  }
}
