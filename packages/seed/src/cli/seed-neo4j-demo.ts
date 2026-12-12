import { pathToFileURL } from "node:url";
import type { Neo4jConnectionConfig } from "@dash/core";
import { generateDataset } from "../generate.ts";
import { Neo4jSeedWriter } from "../writers/neo4j.ts";
import type { SeedWriter } from "../writers/types.ts";
import {
  demoSecrets,
  demoWriterConfig,
  readNeo4jDemoConfig,
  redactSecrets,
  type DemoEnv,
} from "./neo4j-demo-env.ts";

/** Dataset size for the hosted Neo4j demo. The published answers use this size. */
export const DEMO_SEED_SIZE = "small" as const;

/** As-of date for the hosted Neo4j demo. The published answers use this date. */
export const DEMO_SEED_AS_OF = "2026-11-01";

export function demoAsOf(): Date {
  return new Date(`${DEMO_SEED_AS_OF}T00:00:00.000Z`);
}

export function rejectDemoArgs(args: readonly string[]): void {
  if (args.length > 0) throw new Error("This command accepts no arguments.");
}

/** Open the Neo4j writer. The URI scheme selects TLS. Do not set a trust mode here. */
export function openDemoWriter(config: Neo4jConnectionConfig): SeedWriter {
  return new Neo4jSeedWriter(config);
}

export interface RunNeo4jDemoInput {
  env: DemoEnv;
  log?: (line: string) => void;
  openWriter?: (config: Neo4jConnectionConfig) => SeedWriter;
}

/**
 * Write every Fernway domain and the commerce graph to one Neo4j database.
 * The writer replaces owned data. This function does not open another database.
 */
export async function runNeo4jDemoSeed(input: RunNeo4jDemoInput): Promise<void> {
  const settings = readNeo4jDemoConfig(input.env);
  const secrets = demoSecrets(input.env, settings);
  const log = input.log ?? (() => undefined);
  const writer = (input.openWriter ?? openDemoWriter)(demoWriterConfig(settings));
  let caught: unknown;
  try {
    const dataset = generateDataset({ size: DEMO_SEED_SIZE, asOf: demoAsOf() });
    log(`host=${settings.host} database=${settings.database}`);
    const conflicts: string[] = [];
    for (const domain of dataset.domains) {
      const state = await writer.inspect(domain);
      if (state.state === "foreign") conflicts.push(`${domain.key}: ${state.conflicts.join(", ")}`);
    }
    if (conflicts.length > 0) {
      throw new Error(`Dash wrote nothing. These targets hold data that Dash did not create: ${conflicts.join("; ")}.`);
    }
    for (const domain of dataset.domains) {
      const results = await writer.replace(domain, { size: DEMO_SEED_SIZE, asOf: demoAsOf() });
      const rows = results.reduce((sum, item) => sum + item.rows, 0);
      log(`${domain.key}=${rows}`);
    }
  } catch (error) {
    caught = error;
  } finally {
    try {
      await writer.close();
    } catch (error) {
      if (!caught) caught = error;
    }
  }
  if (caught) {
    const message = caught instanceof Error ? caught.message : "Neo4j demo seed failed";
    throw new Error(redactSecrets(message, secrets));
  }
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(entry).href;
}

async function main(): Promise<void> {
  rejectDemoArgs(process.argv.slice(2));
  await runNeo4jDemoSeed({
    env: process.env,
    log: (line) => console.log(line),
  });
}

if (isDirectRun()) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Neo4j demo seed failed";
    console.error(message);
    process.exitCode = 1;
  });
}
