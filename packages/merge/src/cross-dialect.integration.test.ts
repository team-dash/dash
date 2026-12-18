import type { DataAdapter } from "@dash/core";
import { Decimal128 } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openMergeCluster, type MergeCluster } from "./cross-dialect-cluster.ts";
import { MergeSpecError } from "./errors.ts";
import { executeMerge as runMergeEngine, streamMerge, type MergeExecuteOptions, type MergeResult } from "./execute.ts";
import type { DedupeRule, JoinType, KeyCoercion, MergeColumn, MergeSpecInput } from "./spec.ts";

const INSTANT = "2026-06-15T13:45:30.000Z";
const INSTANT_TEXT = "2026-06-15 13:45:30";
const INSTANT_TEXT_MS = "2026-06-15 13:45:30.000";
const DAY = "2026-06-15";

const PARTY_COLUMNS = ["left_code", "left_tag", "right_code", "right_tag"];

type Row = Record<string, unknown>;
type Adapters = { a: DataAdapter; b: DataAdapter };

function cols(names: readonly string[]): MergeColumn[] {
  return names.map((output) => ({
    output,
    source: output.startsWith("right_") ? "b" : "a",
    column: output.replace(/^(left|right)_/, ""),
  }));
}

function spec(input: {
  joinType: JoinType;
  left: string;
  right: string;
  leftKey: string;
  rightKey: string;
  columns: readonly string[];
  keyCoercion?: KeyCoercion;
  dedupe?: DedupeRule;
}): MergeSpecInput {
  return {
    sourceA: { dataSourceId: "src_a", resource: input.left },
    sourceB: { dataSourceId: "src_b", resource: input.right },
    joinType: input.joinType,
    keys: [{ left: input.leftKey, right: input.rightKey }],
    columns: cols(input.columns),
    ...(input.keyCoercion ? { keyCoercion: input.keyCoercion } : {}),
    ...(input.dedupe ? { dedupe: input.dedupe } : {}),
  };
}

function partySpec(
  joinType: JoinType,
  resources: { left: string; right: string } = { left: "parties", right: "parties" },
  dedupe?: DedupeRule,
): MergeSpecInput {
  return spec({
    joinType,
    left: resources.left,
    right: resources.right,
    leftKey: "code",
    rightKey: "code",
    columns: PARTY_COLUMNS,
    ...(dedupe ? { dedupe } : {}),
  });
}

function sorted(rows: readonly Row[]): Row[] {
  return [...rows].sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
}

function expectRows(result: MergeResult, expected: readonly Row[]): void {
  expect(sorted(result.rows)).toEqual(sorted(expected));
  expect(result.rowCount).toBe(expected.length);
}

function comparable(result: MergeResult): Omit<MergeResult, "engine" | "engineFallback"> {
  return {
    schema: result.schema,
    rows: result.rows,
    rowCount: result.rowCount,
    truncated: result.truncated,
    outputLimit: result.outputLimit,
    quality: result.quality,
  };
}

/** Run both engines. The rows and the quality must match. */
async function executeMerge(spec: MergeSpecInput, adapters: Adapters, options?: MergeExecuteOptions): Promise<MergeResult> {
  let memory: MergeResult | undefined;
  let memoryError: unknown;
  try {
    memory = await runMergeEngine(spec, adapters, { ...options, engine: "memory" });
  } catch (error) {
    memoryError = error;
  }
  let duck: MergeResult | undefined;
  let duckError: unknown;
  try {
    duck = await runMergeEngine(spec, adapters, { ...options, engine: "duckdb" });
  } catch (error) {
    duckError = error;
  }
  if (memoryError || duckError || !memory || !duck) {
    if (memoryError && duckError) {
      const memoryText = memoryError instanceof Error ? memoryError.message : String(memoryError);
      const duckText = duckError instanceof Error ? duckError.message : String(duckError);
      if (memoryText !== duckText) {
        throw new Error(`The engines threw different errors. Memory: ${memoryText} DuckDB: ${duckText}`);
      }
      throw memoryError;
    }
    throw memoryError ?? duckError ?? new Error("The merge did not return a result.");
  }
  expect(comparable(duck)).toEqual(comparable(memory));
  expect(memory.engine).toBe("memory");
  expect(duck.engine).toBe("duckdb");
  expect(duck.engineFallback).toBe(false);
  return memory;
}

function partyRows(withNulls: boolean): { inner: Row[]; left: Row[]; full: Row[] } {
  const matched: Row[] = [
    { left_code: "a", left_tag: "Ada", right_code: "a", right_tag: "us" },
    { left_code: "a", left_tag: "Ada", right_code: "a", right_tag: "eu" },
    { left_code: "b", left_tag: "Bea", right_code: "b", right_tag: "apac" },
  ];
  const leftOnly: Row = { left_code: "c", left_tag: "Cy", right_code: null, right_tag: null };
  const rightOnly: Row = { left_code: null, left_tag: null, right_code: "d", right_tag: "only" };
  const left: Row[] = [...matched, leftOnly];
  const full: Row[] = [...left, rightOnly];
  if (!withNulls) {
    return { inner: matched, left, full };
  }
  left.push({ left_code: null, left_tag: "Nia", right_code: null, right_tag: null });
  full.push(
    { left_code: null, left_tag: "Nia", right_code: null, right_tag: null },
    { left_code: null, left_tag: null, right_code: null, right_tag: "none" },
  );
  return { inner: matched, left, full };
}

async function expectPartyMatrix(
  adapters: Adapters,
  resources: { left: string; right: string },
  withNulls: boolean,
): Promise<void> {
  const expected = partyRows(withNulls);
  expectRows(await executeMerge(partySpec("inner", resources), adapters), expected.inner);
  expectRows(await executeMerge(partySpec("left", resources), adapters), expected.left);
  expectRows(await executeMerge(partySpec("full", resources), adapters), expected.full);
  for (const dedupe of ["first", "last"] as const) {
    const result = await executeMerge(partySpec("inner", resources, dedupe), adapters);
    expect(result.rowCount).toBe(2);
    const ada = result.rows.find((row) => row.left_tag === "Ada");
    const bea = result.rows.find((row) => row.left_tag === "Bea");
    expect(["us", "eu"]).toContain(ada?.right_tag);
    expect(bea).toMatchObject({ left_code: "b", right_tag: "apac" });
  }
}

async function expectCase(adapters: Adapters, resources: { left: string; right: string }): Promise<void> {
  const result = await executeMerge(
    spec({
      joinType: "inner",
      left: resources.left,
      right: resources.right,
      leftKey: "label",
      rightKey: "label",
      columns: ["left_label", "left_tag", "right_label", "right_tag"],
    }),
    adapters,
  );
  expectRows(result, [
    { left_label: "ada", left_tag: "lower", right_label: "ada", right_tag: "lower" },
    { left_label: "ada ", left_tag: "trail", right_label: "ada ", right_tag: "trail" },
  ]);
}

async function cell(
  adapter: DataAdapter,
  resource: string,
  column: string,
  tag: string,
): Promise<unknown> {
  const result = await adapter.query({
    resource,
    columns: [column],
    filters: [{ column: "tag", op: "eq", value: tag }],
    limit: 2,
  });
  expect(result.rowCount).toBe(1);
  return result.rows[0]?.[column];
}

function isoOf(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Not a date: ${String(value)}`);
  }
  return date.toISOString();
}

const LEFT_PARTIES: Row[] = [
  { code: "a", tag: "Ada", seq: 1 },
  { code: "b", tag: "Bea", seq: 1 },
  { code: "c", tag: "Cy", seq: 1 },
  { code: null, tag: "Nia", seq: 1 },
];

const RIGHT_PARTIES: Row[] = [
  { code: "a", tag: "us", seq: 1 },
  { code: "a", tag: "eu", seq: 2 },
  { code: "b", tag: "apac", seq: 1 },
  { code: "d", tag: "only", seq: 1 },
  { code: null, tag: "none", seq: 1 },
];

const LEFT_LABELS: Row[] = [
  { label: "Ada", tag: "upper" },
  { label: "ada", tag: "lower" },
  { label: " ada", tag: "lead" },
  { label: "ada ", tag: "trail" },
];

const RIGHT_LABELS: Row[] = [
  { label: "ada", tag: "lower" },
  { label: "ADA", tag: "upper" },
  { label: "ada ", tag: "trail" },
  { label: " Ada", tag: "lead" },
];

describe("cross-dialect container merges", () => {
  let cluster: MergeCluster | undefined;

  function ready(): MergeCluster {
    if (!cluster) throw new Error("The cluster is not open.");
    return cluster;
  }

  beforeAll(async () => {
    cluster = await openMergeCluster();
    await seed(cluster);
  });

  afterAll(async () => {
    await cluster?.close();
  });

  describe("Postgres and MongoDB", () => {
    function adapters(): Adapters {
      const current = ready();
      return { a: current.postgres, b: current.mongodb };
    }

    it("joins parties for inner, left, and full, and keeps null keys apart", async () => {
      const resources = { left: "parties", right: "parties" };
      await expectPartyMatrix(adapters(), resources, true);
      const full = await executeMerge(partySpec("full", resources), adapters());
      expect(full.schema.every((column) => column.nullable)).toBe(true);
      const inner = await executeMerge(partySpec("inner"), adapters());
      expect(inner.schema).toEqual([
        { name: "left_code", type: "string", nullable: true },
        { name: "left_tag", type: "string", nullable: false },
        { name: "right_code", type: "string", nullable: true },
        { name: "right_tag", type: "string", nullable: false },
      ]);
    });

    it("keeps case and surrounding spaces in a text key", async () => {
      await expectCase(adapters(), { left: "labels", right: "labels" });
    });

    it("rejects an integer key against a string key in strict mode", async () => {
      const input = spec({
        joinType: "inner",
        left: "ids",
        right: "id_text",
        leftKey: "id",
        rightKey: "id",
        columns: ["left_id", "left_tag", "right_id", "right_tag"],
      });
      await expect(executeMerge(input, adapters())).rejects.toBeInstanceOf(MergeSpecError);
      await expect(executeMerge(input, adapters())).rejects.toThrow(/Join key types differ/);
    });

    it("joins an integer to numeric text with string or number coercion", async () => {
      const columns = ["left_id", "left_tag", "right_id", "right_tag"];
      const stringJoin = await executeMerge(
        spec({
          joinType: "inner",
          left: "ids",
          right: "id_text",
          leftKey: "id",
          rightKey: "id",
          columns,
          keyCoercion: "string",
        }),
        adapters(),
      );
      expectRows(stringJoin, [
        { left_id: 1, left_tag: "Ada", right_id: "1", right_tag: "us" },
        { left_id: 2, left_tag: "Bea", right_id: "2", right_tag: "eu" },
      ]);

      const numberJoin = await executeMerge(
        spec({
          joinType: "inner",
          left: "ids",
          right: "id_text",
          leftKey: "id",
          rightKey: "id",
          columns,
          keyCoercion: "number",
        }),
        adapters(),
      );
      expectRows(numberJoin, [
        { left_id: 1, left_tag: "Ada", right_id: "1", right_tag: "us" },
        { left_id: 1, left_tag: "Ada", right_id: "1.0", right_tag: "tenths" },
        { left_id: 2, left_tag: "Bea", right_id: "2", right_tag: "eu" },
      ]);

      // Number coercion parses every key. Text that is not a number stops the merge.
      await expect(
        executeMerge(
          spec({
            joinType: "inner",
            left: "ids",
            right: "id_word",
            leftKey: "id",
            rightKey: "id",
            columns,
            keyCoercion: "number",
          }),
          adapters(),
        ),
      ).rejects.toThrow(/is not a number/);
    });

    it("joins decimal text to a number in strict mode and keeps string coercion exact", async () => {
      await expect(cell(ready().postgres, "amounts", "amt", "Ada")).resolves.toBe("10.50");
      const columns = ["left_amt", "left_tag", "right_amt", "right_tag"];
      const strictJoin = await executeMerge(
        spec({
          joinType: "inner",
          left: "amounts",
          right: "amounts_num",
          leftKey: "amt",
          rightKey: "amt",
          columns,
        }),
        adapters(),
      );
      expectRows(strictJoin, [
        { left_amt: "10.50", left_tag: "Ada", right_amt: 10.5, right_tag: "us" },
        { left_amt: "2.00", left_tag: "Bea", right_amt: 2, right_tag: "eu" },
      ]);
      const asNumber = await executeMerge(
        spec({
          joinType: "inner",
          left: "amounts",
          right: "amounts_num",
          leftKey: "amt",
          rightKey: "amt",
          columns,
          keyCoercion: "number",
        }),
        adapters(),
      );
      expectRows(asNumber, [
        { left_amt: "10.50", left_tag: "Ada", right_amt: 10.5, right_tag: "us" },
        { left_amt: "2.00", left_tag: "Bea", right_amt: 2, right_tag: "eu" },
      ]);

      const textToNumber = await executeMerge(
        spec({
          joinType: "inner",
          left: "amounts",
          right: "amounts_num",
          leftKey: "amt",
          rightKey: "amt",
          columns,
          keyCoercion: "string",
        }),
        adapters(),
      );
      expect(textToNumber.rowCount).toBe(0);

      const textToText = await executeMerge(
        spec({
          joinType: "inner",
          left: "amounts",
          right: "amounts_dec",
          leftKey: "amt",
          rightKey: "amt",
          columns,
          keyCoercion: "string",
        }),
        adapters(),
      );
      expectRows(textToText, [
        { left_amt: "10.50", left_tag: "Ada", right_amt: "10.50", right_tag: "us" },
        { left_amt: "2.00", left_tag: "Bea", right_amt: "2.00", right_tag: "eu" },
      ]);
    });

    it("joins a timestamptz value to an ISO string", async () => {
      const postgresAt = await cell(ready().postgres, "events", "at", "Ada");
      const mongoAt = await cell(ready().mongodb, "events", "at", "us");
      expect(postgresAt).toBeInstanceOf(Date);
      expect(isoOf(postgresAt)).toBe(INSTANT);
      expect(mongoAt).toBe(INSTANT);
      const result = await executeMerge(
        spec({
          joinType: "inner",
          left: "events",
          right: "events",
          leftKey: "at",
          rightKey: "at",
          columns: ["left_tag", "right_tag"],
        }),
        adapters(),
      );
      expectRows(result, [{ left_tag: "Ada", right_tag: "us" }]);
    });

    it("returns the same full join from streamMerge", async () => {
      const executed = await executeMerge(partySpec("full"), adapters());
      for (const engine of ["memory", "duckdb"] as const) {
        const stream = await streamMerge(partySpec("full"), adapters(), { engine });
        const rows: Row[] = [];
        for await (const row of stream.rows) rows.push(row);
        expectRows({ ...executed, rows }, executed.rows);
        expect(stream.schema.every((column) => column.nullable)).toBe(true);
        expect(stream.engine).toBe(engine);
        expect(stream.engineFallback).toBe(false);
      }
    });
  });

  describe("MySQL and Postgres", () => {
    function adapters(): Adapters {
      const current = ready();
      return { a: current.mysql, b: current.postgres };
    }

    it("joins parties for inner, left, and full, and keeps null keys apart", async () => {
      await expectPartyMatrix(adapters(), { left: "parties", right: "party_b" }, true);
    });

    it("keeps case and surrounding spaces in a text key", async () => {
      await expectCase(adapters(), { left: "labels", right: "label_b" });
    });

    it("joins integer keys in strict mode", async () => {
      const result = await executeMerge(
        spec({
          joinType: "full",
          left: "ids",
          right: "ids",
          leftKey: "id",
          rightKey: "id",
          columns: ["left_id", "left_tag", "right_id", "right_tag"],
        }),
        adapters(),
      );
      expectRows(result, [
        { left_id: 1, left_tag: "Ada", right_id: 1, right_tag: "Ada" },
        { left_id: 2, left_tag: "Bea", right_id: 2, right_tag: "Bea" },
        { left_id: 3, left_tag: "Cy", right_id: 3, right_tag: "Cy" },
        { left_id: null, left_tag: null, right_id: 4, right_tag: "Dee" },
      ]);
    });

    it("joins decimal text in strict mode", async () => {
      const columns = ["left_amt", "right_amt"];
      const base = {
        joinType: "inner" as const,
        left: "amounts",
        right: "amounts",
        leftKey: "amt",
        rightKey: "amt",
        columns,
      };
      const strictJoin = await executeMerge(spec(base), adapters());
      expectRows(strictJoin, [
        { left_amt: "10.50", right_amt: "10.50" },
        { left_amt: "2.00", right_amt: "2.00" },
      ]);
      const asText = await executeMerge(spec({ ...base, keyCoercion: "string" }), adapters());
      expectRows(asText, [
        { left_amt: "10.50", right_amt: "10.50" },
        { left_amt: "2.00", right_amt: "2.00" },
      ]);
      const asNumber = await executeMerge(spec({ ...base, keyCoercion: "number" }), adapters());
      expectRows(asNumber, [
        { left_amt: "10.50", right_amt: "10.50" },
        { left_amt: "2.00", right_amt: "2.00" },
      ]);
    });

    it("joins a date or a timestamp only when the UTC forms match", async () => {
      const mysqlDay = await cell(ready().mysql, "days", "day", "Ada");
      const postgresDay = await cell(ready().postgres, "days", "day", "Ada");
      const mysqlAt = await cell(ready().mysql, "events", "at", "Ada");
      const postgresAt = await cell(ready().postgres, "events", "at", "Ada");
      expect(mysqlDay).toBe(DAY);
      expect(postgresDay).toBeInstanceOf(Date);
      // The MySQL cluster uses UTC, so the driver returns this wall-clock text.
      expect(mysqlAt).toBe(INSTANT_TEXT);
      expect(postgresAt).toBeInstanceOf(Date);
      expect(isoOf(postgresAt)).toBe(INSTANT);

      const dayJoin = await executeMerge(
        spec({
          joinType: "inner",
          left: "days",
          right: "days",
          leftKey: "day",
          rightKey: "day",
          columns: ["left_tag", "right_tag"],
        }),
        adapters(),
      );
      const sameDay = isoOf(mysqlDay) === isoOf(postgresDay);
      expect(dayJoin.rowCount).toBe(sameDay ? 1 : 0);

      const timeJoin = await executeMerge(
        spec({
          joinType: "inner",
          left: "events",
          right: "events",
          leftKey: "at",
          rightKey: "at",
          columns: ["left_tag", "right_tag"],
        }),
        adapters(),
      );
      const sameTime = isoOf(mysqlAt) === isoOf(postgresAt);
      expect(timeJoin.rowCount).toBe(sameTime ? 1 : 0);

      // String coercion keeps the MySQL text. It turns a Date into a UTC ISO string.
      const textJoin = await executeMerge(
        spec({
          joinType: "inner",
          left: "events",
          right: "events",
          leftKey: "at",
          rightKey: "at",
          columns: ["left_tag", "right_tag"],
          keyCoercion: "string",
        }),
        adapters(),
      );
      expect(textJoin.rowCount).toBe(0);
    });
  });

  describe("MongoDB and ClickHouse", () => {
    function adapters(): Adapters {
      const current = ready();
      return { a: current.mongodb, b: current.clickhouse };
    }

    it("joins parties for inner, left, and full", async () => {
      const resources = { left: "party_a", right: "parties" };
      await expectPartyMatrix(adapters(), resources, false);
      const full = await executeMerge(partySpec("full", resources), adapters());
      expect(full.schema.every((column) => column.nullable)).toBe(true);
    });

    it("keeps case and surrounding spaces in a text key", async () => {
      await expectCase(adapters(), { left: "label_a", right: "labels" });
    });

    it("joins ClickHouse Int32 to a number in strict mode", async () => {
      const mongoId = await cell(ready().mongodb, "id_num", "id", "Ada");
      const clickhouseId = await cell(ready().clickhouse, "ids", "id", "us");
      expect(mongoId).toBe(1);
      expect(clickhouseId).toBe(1);
      const result = await executeMerge(
        spec({
          joinType: "inner",
          left: "id_num",
          right: "ids",
          leftKey: "id",
          rightKey: "id",
          columns: ["left_id", "left_tag", "right_id", "right_tag"],
        }),
        adapters(),
      );
      expectRows(result, [
        { left_id: 1, left_tag: "Ada", right_id: 1, right_tag: "us" },
        { left_id: 2, left_tag: "Bea", right_id: 2, right_tag: "eu" },
      ]);
    });

    it("joins ClickHouse Nullable(String) in strict mode and keeps null keys apart", async () => {
      const mongoCode = await cell(ready().mongodb, "null_keys", "code", "Ada");
      const clickhouseCode = await cell(ready().clickhouse, "null_keys", "code", "us");
      expect(mongoCode).toBe("a");
      expect(clickhouseCode).toBe("a");
      const result = await executeMerge(
        spec({
          joinType: "full",
          left: "null_keys",
          right: "null_keys",
          leftKey: "code",
          rightKey: "code",
          columns: PARTY_COLUMNS,
        }),
        adapters(),
      );
      expectRows(result, [
        { left_code: "a", left_tag: "Ada", right_code: "a", right_tag: "us" },
        { left_code: null, left_tag: "Nia", right_code: null, right_tag: null },
        { left_code: null, left_tag: null, right_code: null, right_tag: "none" },
      ]);
    });

    it("joins a Date value to a ClickHouse Date, and a DateTime when the UTC forms match", async () => {
      const mongoDay = await cell(ready().mongodb, "days", "day", "Ada");
      const clickhouseDay = await cell(ready().clickhouse, "days", "day", "us");
      expect(mongoDay).toBe(`${DAY}T00:00:00.000Z`);
      expect(clickhouseDay).toBe(DAY);
      const dayJoin = await executeMerge(
        spec({
          joinType: "inner",
          left: "days",
          right: "days",
          leftKey: "day",
          rightKey: "day",
          columns: ["left_tag", "right_tag"],
        }),
        adapters(),
      );
      expectRows(dayJoin, [{ left_tag: "Ada", right_tag: "us" }]);

      const mongoAt = await cell(ready().mongodb, "events", "at", "us");
      const clickhouseAt = await cell(ready().clickhouse, "events", "at", "us");
      expect(mongoAt).toBe(INSTANT);
      expect(clickhouseAt).toBe(INSTANT_TEXT);
      const timeJoin = await executeMerge(
        spec({
          joinType: "inner",
          left: "events",
          right: "events",
          leftKey: "at",
          rightKey: "at",
          columns: ["left_tag", "right_tag"],
        }),
        adapters(),
      );
      const sameTime = isoOf(mongoAt) === isoOf(clickhouseAt);
      expect(timeJoin.rowCount).toBe(sameTime ? 1 : 0);
    });

    it("joins ClickHouse DateTime64 to a date when the UTC forms match", async () => {
      const mongoAt = await cell(ready().mongodb, "events", "at", "us");
      const clickhouseAt = await cell(ready().clickhouse, "instants64", "at", "us");
      expect(mongoAt).toBe(INSTANT);
      expect(clickhouseAt).toBe(INSTANT_TEXT_MS);
      const result = await executeMerge(
        spec({
          joinType: "inner",
          left: "events",
          right: "instants64",
          leftKey: "at",
          rightKey: "at",
          columns: ["left_tag", "right_tag"],
        }),
        adapters(),
      );
      const sameTime = isoOf(mongoAt) === isoOf(clickhouseAt);
      expect(result.rowCount).toBe(sameTime ? 1 : 0);
      if (sameTime) expectRows(result, [{ left_tag: "us", right_tag: "us" }]);
    });

    it("joins decimal text to a ClickHouse decimal in strict mode", async () => {
      const clickhouseAmt = await cell(ready().clickhouse, "amounts", "amt", "us");
      expect(clickhouseAmt).toBe(10.5);
      const strictJoin = await executeMerge(
        spec({
          joinType: "inner",
          left: "amounts_num",
          right: "amounts",
          leftKey: "amt",
          rightKey: "amt",
          columns: ["left_amt", "left_tag", "right_amt", "right_tag"],
        }),
        adapters(),
      );
      expectRows(strictJoin, [
        { left_amt: 10.5, left_tag: "us", right_amt: 10.5, right_tag: "us" },
        { left_amt: 2, left_tag: "eu", right_amt: 2, right_tag: "eu" },
      ]);

      const decimalInput = {
        joinType: "inner" as const,
        left: "amounts_dec",
        right: "amounts",
        leftKey: "amt",
        rightKey: "amt",
        columns: ["left_amt", "right_amt"],
      };
      const strictText = await executeMerge(spec(decimalInput), adapters());
      expectRows(strictText, [
        { left_amt: "10.50", right_amt: 10.5 },
        { left_amt: "2.00", right_amt: 2 },
      ]);
      const asNumber = await executeMerge(spec({ ...decimalInput, keyCoercion: "number" }), adapters());
      expectRows(asNumber, [
        { left_amt: "10.50", right_amt: 10.5 },
        { left_amt: "2.00", right_amt: 2 },
      ]);
      const asText = await executeMerge(spec({ ...decimalInput, keyCoercion: "string" }), adapters());
      expect(asText.rowCount).toBe(0);
    });
  });
});

async function seed(cluster: MergeCluster): Promise<void> {
  await seedPostgres(cluster);
  await seedMysql(cluster);
  await seedMongo(cluster);
  await seedClickHouse(cluster);
}

async function seedPostgres(cluster: MergeCluster): Promise<void> {
  await cluster.postgresQuery(`
    CREATE TABLE parties (
      code text,
      tag text NOT NULL,
      seq integer NOT NULL
    )
  `);
  await cluster.postgresQuery(`
    CREATE TABLE labels (
      label text NOT NULL,
      tag text NOT NULL
    )
  `);
  await cluster.postgresQuery(`
    CREATE TABLE ids (
      id integer NOT NULL,
      tag text NOT NULL
    )
  `);
  await cluster.postgresQuery(`
    CREATE TABLE amounts (
      amt numeric(12, 2) NOT NULL,
      tag text NOT NULL
    )
  `);
  await cluster.postgresQuery(`
    CREATE TABLE events (
      at timestamptz NOT NULL,
      tag text NOT NULL
    )
  `);
  await cluster.postgresQuery(`
    CREATE TABLE days (
      day date NOT NULL,
      tag text NOT NULL
    )
  `);
  await cluster.postgresQuery(`
    CREATE TABLE party_b (
      code text,
      tag text NOT NULL,
      seq integer NOT NULL
    )
  `);
  await cluster.postgresQuery(`
    CREATE TABLE label_b (
      label text NOT NULL,
      tag text NOT NULL
    )
  `);
  for (const row of LEFT_PARTIES) {
    await cluster.postgresQuery("INSERT INTO parties (code, tag, seq) VALUES ($1, $2, $3)", [
      row.code,
      row.tag,
      row.seq,
    ]);
  }
  for (const row of LEFT_LABELS) {
    await cluster.postgresQuery("INSERT INTO labels (label, tag) VALUES ($1, $2)", [row.label, row.tag]);
  }
  for (const [id, tag] of [
    [1, "Ada"],
    [2, "Bea"],
    [3, "Cy"],
    [4, "Dee"],
  ] as const) {
    await cluster.postgresQuery("INSERT INTO ids (id, tag) VALUES ($1, $2)", [id, tag]);
  }
  for (const row of RIGHT_PARTIES) {
    await cluster.postgresQuery("INSERT INTO party_b (code, tag, seq) VALUES ($1, $2, $3)", [
      row.code,
      row.tag,
      row.seq,
    ]);
  }
  for (const row of RIGHT_LABELS) {
    await cluster.postgresQuery("INSERT INTO label_b (label, tag) VALUES ($1, $2)", [row.label, row.tag]);
  }
  await cluster.postgresQuery("INSERT INTO amounts (amt, tag) VALUES ($1, $2), ($3, $4)", [
    "10.50",
    "Ada",
    "2.00",
    "Bea",
  ]);
  await cluster.postgresQuery("INSERT INTO events (at, tag) VALUES ($1, $2)", [INSTANT, "Ada"]);
  await cluster.postgresQuery("INSERT INTO days (day, tag) VALUES ($1, $2)", [DAY, "Ada"]);
}

async function seedMysql(cluster: MergeCluster): Promise<void> {
  await cluster.mysqlQuery(`
    CREATE TABLE parties (
      code VARCHAR(32) NULL,
      tag VARCHAR(64) NOT NULL,
      seq INT NOT NULL
    )
  `);
  await cluster.mysqlQuery(`
    CREATE TABLE labels (
      label VARCHAR(32) NOT NULL,
      tag VARCHAR(64) NOT NULL
    )
  `);
  await cluster.mysqlQuery(`
    CREATE TABLE ids (
      id INT NOT NULL,
      tag VARCHAR(64) NOT NULL
    )
  `);
  await cluster.mysqlQuery(`
    CREATE TABLE amounts (
      amt DECIMAL(12, 2) NOT NULL,
      tag VARCHAR(64) NOT NULL
    )
  `);
  await cluster.mysqlQuery(`
    CREATE TABLE events (
      at TIMESTAMP NOT NULL,
      tag VARCHAR(64) NOT NULL
    )
  `);
  await cluster.mysqlQuery(`
    CREATE TABLE days (
      day DATE NOT NULL,
      tag VARCHAR(64) NOT NULL
    )
  `);
  for (const row of LEFT_PARTIES) {
    await cluster.mysqlQuery("INSERT INTO parties (code, tag, seq) VALUES (?, ?, ?)", [row.code, row.tag, row.seq]);
  }
  for (const row of LEFT_LABELS) {
    await cluster.mysqlQuery("INSERT INTO labels (label, tag) VALUES (?, ?)", [row.label, row.tag]);
  }
  for (const [id, tag] of [
    [1, "Ada"],
    [2, "Bea"],
    [3, "Cy"],
  ] as const) {
    await cluster.mysqlQuery("INSERT INTO ids (id, tag) VALUES (?, ?)", [id, tag]);
  }
  await cluster.mysqlQuery("INSERT INTO amounts (amt, tag) VALUES (?, ?), (?, ?)", ["10.50", "Ada", "2.00", "Bea"]);
  await cluster.mysqlQuery("INSERT INTO events (at, tag) VALUES (?, ?)", [INSTANT_TEXT, "Ada"]);
  await cluster.mysqlQuery("INSERT INTO days (day, tag) VALUES (?, ?)", [DAY, "Ada"]);
}

async function seedMongo(cluster: MergeCluster): Promise<void> {
  await cluster.mongoInsert("parties", RIGHT_PARTIES);
  await cluster.mongoInsert(
    "party_a",
    LEFT_PARTIES.filter((row) => row.code !== null),
  );
  await cluster.mongoInsert("labels", RIGHT_LABELS);
  await cluster.mongoInsert("label_a", LEFT_LABELS);
  await cluster.mongoInsert("id_text", [
    { id: "1", tag: "us" },
    { id: "2", tag: "eu" },
    { id: "1.0", tag: "tenths" },
  ]);
  await cluster.mongoInsert("id_word", [{ id: "x", tag: "ex" }]);
  await cluster.mongoInsert("id_num", [
    { id: 1, tag: "Ada" },
    { id: 2, tag: "Bea" },
  ]);
  await cluster.mongoInsert("amounts_num", [
    { amt: 10.5, tag: "us" },
    { amt: 2, tag: "eu" },
  ]);
  await cluster.mongoInsert("amounts_dec", [
    { amt: Decimal128.fromString("10.50"), tag: "us" },
    { amt: Decimal128.fromString("2.00"), tag: "eu" },
  ]);
  await cluster.mongoInsert("events", [{ at: new Date(INSTANT), tag: "us" }]);
  await cluster.mongoInsert("days", [{ day: new Date(`${DAY}T00:00:00.000Z`), tag: "Ada" }]);
  await cluster.mongoInsert("null_keys", [
    { code: "a", tag: "Ada" },
    { code: null, tag: "Nia" },
  ]);
}

async function seedClickHouse(cluster: MergeCluster): Promise<void> {
  await cluster.clickhouseCommand(`
    CREATE TABLE parties (
      code String,
      tag String,
      seq Int32
    ) ENGINE = MergeTree ORDER BY (code, seq)
  `);
  await cluster.clickhouseCommand(`
    CREATE TABLE labels (
      label String,
      tag String
    ) ENGINE = MergeTree ORDER BY (label, tag)
  `);
  await cluster.clickhouseCommand(`
    CREATE TABLE ids (
      id Int32,
      tag String
    ) ENGINE = MergeTree ORDER BY id
  `);
  await cluster.clickhouseCommand(`
    CREATE TABLE amounts (
      amt Decimal(12, 2),
      tag String
    ) ENGINE = MergeTree ORDER BY tag
  `);
  await cluster.clickhouseCommand(`
    CREATE TABLE events (
      at DateTime('UTC'),
      tag String
    ) ENGINE = MergeTree ORDER BY tag
  `);
  await cluster.clickhouseCommand(`
    CREATE TABLE days (
      day Date,
      tag String
    ) ENGINE = MergeTree ORDER BY tag
  `);
  await cluster.clickhouseCommand(`
    CREATE TABLE null_keys (
      code Nullable(String),
      tag String
    ) ENGINE = MergeTree ORDER BY tag
  `);
  await cluster.clickhouseCommand(`
    CREATE TABLE instants64 (
      at DateTime64(3, 'UTC'),
      tag String
    ) ENGINE = MergeTree ORDER BY tag
  `);

  const parties = RIGHT_PARTIES.filter((row) => row.code !== null);
  await cluster.clickhouseInsert("parties", parties);
  await cluster.clickhouseInsert("labels", RIGHT_LABELS);
  await cluster.clickhouseInsert("ids", [
    { id: 1, tag: "us" },
    { id: 2, tag: "eu" },
  ]);
  await cluster.clickhouseInsert("amounts", [
    { amt: "10.50", tag: "us" },
    { amt: "2.00", tag: "eu" },
  ]);
  await cluster.clickhouseInsert("events", [{ at: INSTANT_TEXT, tag: "us" }]);
  await cluster.clickhouseInsert("days", [{ day: DAY, tag: "us" }]);
  await cluster.clickhouseInsert("null_keys", [
    { code: "a", tag: "us" },
    { code: null, tag: "none" },
  ]);
  await cluster.clickhouseInsert("instants64", [{ at: INSTANT_TEXT_MS, tag: "us" }]);
}

