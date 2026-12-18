import type { MergeFanOutGuard, MergeQuality, MergeStepReport } from "@dash/core";
import { createDuckDbEngine } from "./engine-duckdb.ts";
import { createMemoryEngine } from "./engine-memory.ts";
import type { PreparedUnionColumn } from "./plan.ts";
import { columnTypeFamily } from "./schema-match.ts";
import {
  DEFAULT_DUCKDB_MAX_TEMP,
  DEFAULT_DUCKDB_MEMORY_LIMIT,
  DEFAULT_DUCKDB_ROW_THRESHOLD,
  type ResolvedMergeOptions,
} from "./source-read.ts";
import type { DedupeRule, JoinType, KeyCoercion, KeyNormalize, MergeEngineChoice, MergeTypeFamily, ValueCoercion } from "./spec.ts";

export { DEFAULT_DUCKDB_MAX_TEMP, DEFAULT_DUCKDB_MEMORY_LIMIT, DEFAULT_DUCKDB_ROW_THRESHOLD };

export type MergeEngineName = "memory" | "duckdb";

export interface EngineColumn {
  name: string;
  type: string;
  nullable: boolean;
  family: MergeTypeFamily;
}

export interface EngineTable {
  columns: EngineColumn[];
  rows: Record<string, unknown>[];
}

export interface EngineJoinColumn {
  output: string;
  side: "left" | "right";
  column: string;
  coerce?: ValueCoercion;
}

export interface EngineJoinRequest {
  joinType: JoinType;
  dedupe: DedupeRule;
  keyCoercion: KeyCoercion;
  /** Text changes for the join keys. Omit it to keep the key text. */
  keyNormalize?: KeyNormalize;
  guard?: MergeFanOutGuard;
  leftLabel: string;
  rightLabel: string;
  leftKeys: string[];
  rightKeys: string[];
  leftFamilies: MergeTypeFamily[];
  rightFamilies: MergeTypeFamily[];
  columns: EngineJoinColumn[];
  left: EngineTable;
  right: EngineTable;
  maxOutputRows: number;
}

export interface EngineUnionRequest {
  columns: PreparedUnionColumn[];
  provenance: string | false;
  dedupe: DedupeRule;
  inputs: { name: string; table: EngineTable }[];
  maxOutputRows: number;
}

export interface EngineJoinResult {
  rows: Record<string, unknown>[];
  quality: MergeQuality;
}

export interface EngineUnionResult {
  rows: Record<string, unknown>[];
  union: NonNullable<MergeStepReport["union"]>;
}

export interface MergeEngine {
  readonly name: MergeEngineName;
  join(request: EngineJoinRequest): Promise<EngineJoinResult>;
  union(request: EngineUnionRequest): Promise<EngineUnionResult>;
  close(): Promise<void>;
}

export interface MergeEngineReport {
  engine: MergeEngineName;
  engineFallback: boolean;
}

/** `auto` uses DuckDB when the input row count is above the threshold. */
export function chooseEngineName(choice: MergeEngineChoice, rows: number, threshold: number): MergeEngineName {
  if (choice === "memory") return "memory";
  if (choice === "duckdb") return "duckdb";
  return rows > threshold ? "duckdb" : "memory";
}

export function engineColumns(
  columns: readonly { name: string; type: string; nullable: boolean }[],
): EngineColumn[] {
  return columns.map((column) => ({
    name: column.name,
    type: column.type,
    nullable: column.nullable,
    family: columnTypeFamily(column.type),
  }));
}

export interface MergeEngineSession {
  engineFor(rowCount: number): Promise<MergeEngine>;
  report(): MergeEngineReport;
  close(): Promise<void>;
}

/**
 * Open the engines for one merge.
 * DuckDB stays closed until a step needs it.
 * A host that cannot load the native module uses the in-memory engine.
 */
export async function openEngineSession(
  options: ResolvedMergeOptions,
  specEngine: MergeEngineChoice | undefined,
): Promise<MergeEngineSession> {
  const memory = createMemoryEngine();
  let duck: MergeEngine | undefined;
  let failed = false;
  let fallback = false;
  let usedDuck = false;
  const choice = options.engine ?? specEngine ?? "auto";

  return {
    async engineFor(rowCount: number): Promise<MergeEngine> {
      const want = chooseEngineName(choice, rowCount, options.duckdbRowThreshold);
      if ((want === "memory" && !usedDuck) || failed) return memory;
      if (!duck) {
        const opened = await createDuckDbEngine(options);
        if (!opened) {
          failed = true;
          fallback = true;
          return memory;
        }
        duck = opened;
      }
      usedDuck = true;
      return duck;
    },
    report(): MergeEngineReport {
      return { engine: usedDuck ? "duckdb" : "memory", engineFallback: fallback };
    },
    async close(): Promise<void> {
      await duck?.close();
    },
  };
}
