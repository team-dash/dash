import { randomBytes } from "node:crypto";
import type { ExportTarget } from "@dash/core";
import { expect, it } from "vitest";
import { ExportConfirmationError, ExportConflictError, ExportSchemaError } from "./errors.ts";
import type { DatasetExporter, ExportRequest } from "./job.ts";
import type { ExportProgress } from "@dash/core";

export interface ExportFixture {
  open(): DatasetExporter;
  target(table: string): ExportTarget;
  rows(target: ExportTarget): Promise<Record<string, unknown>[]>;
  drop(target: ExportTarget): Promise<void>;
}

const columns = [
  { name: "id", type: "integer", nullable: false },
  { name: "label", type: "string", nullable: false },
  { name: "amount", type: "decimal", nullable: true },
  { name: "active", type: "boolean", nullable: false },
  { name: "day", type: "date", nullable: false },
  { name: "at", type: "timestamp", nullable: false },
  { name: "meta", type: "json", nullable: true },
];

function row(id: number, label: string, amount: string | null, active: boolean): Record<string, unknown> {
  return {
    id,
    label,
    amount,
    active,
    day: "2024-01-02",
    at: "2024-01-02T03:04:05.000Z",
    meta: amount === null ? null : { ok: true },
  };
}

function request(
  target: ExportTarget,
  mode: ExportRequest["mode"],
  confirmReplace: boolean,
  rows: Record<string, unknown>[],
  extraColumn = false,
): ExportRequest {
  return {
    dataset: {
      name: "Orders",
      columns: extraColumn ? [...columns, { name: "note", type: "string", nullable: true }] : columns,
      rows: extraColumn ? rows.map((entry) => ({ ...entry, note: "x" })) : rows,
    },
    target,
    mode,
    confirmReplace,
  };
}

export function exportTableName(): string {
  return `exp_${randomBytes(4).toString("hex")}`;
}

/** The create, append, and replace contract for one destination. */
export function registerExportContract(fixture: ExportFixture): void {
  it("creates a table, refuses a second create, and appends only matching columns", async () => {
    const target = fixture.target(exportTableName());
    const exporter = fixture.open();
    const progress: ExportProgress[] = [];
    try {
      const created = await exporter.exportDataset(
        request(target, "create", false, [row(1, "alpha", "1.50", true), row(2, "beta", null, false)]),
        { onProgress: (event) => progress.push(event), batchRows: 1 },
      );
      expect(created.rowsWritten).toBe(2);
      expect(created.created).toBe(true);
      expect(created.batches).toBe(2);
      expect(progress.some((event) => event.phase === "write" && event.rowsWritten === 1)).toBe(true);
      expect(await labels(fixture, target)).toEqual(["alpha", "beta"]);

      await expect(exporter.exportDataset(request(target, "create", false, [row(3, "nope", "1", true)]))).rejects.toBeInstanceOf(
        ExportConflictError,
      );
      expect(await labels(fixture, target)).toEqual(["alpha", "beta"]);

      await exporter.exportDataset(request(target, "append", false, [row(3, "gamma", "2", true)]));
      expect(await labels(fixture, target)).toEqual(["alpha", "beta", "gamma"]);

      await expect(
        exporter.exportDataset(request(target, "append", false, [row(4, "delta", "3", true)], true)),
      ).rejects.toBeInstanceOf(ExportSchemaError);
      expect(await labels(fixture, target)).toEqual(["alpha", "beta", "gamma"]);
    } finally {
      await exporter.close();
      await fixture.drop(target);
    }
  });

  it("does not replace rows unless the caller confirms", async () => {
    const target = fixture.target(exportTableName());
    const exporter = fixture.open();
    try {
      await exporter.exportDataset(request(target, "create", false, [row(1, "alpha", "1.50", true)]));
      await expect(
        exporter.exportDataset(request(target, "replace", false, [row(9, "next", "4", false)])),
      ).rejects.toBeInstanceOf(ExportConfirmationError);
      expect(await labels(fixture, target)).toEqual(["alpha"]);

      const replaced = await exporter.exportDataset(
        request(target, "replace", true, [row(9, "next", "4", false)]),
      );
      expect(replaced.replaced).toBe(true);
      expect(await labels(fixture, target)).toEqual(["next"]);
      const stored = await fixture.rows(target);
      expect(text(stored[0]?.meta)).toContain("ok");
      expect(isNull(stored[0]?.amount)).toBe(false);
    } finally {
      await exporter.close();
      await fixture.drop(target);
    }
  });

  it("does not create a table when a cell is invalid", async () => {
    const target = fixture.target(exportTableName());
    const exporter = fixture.open();
    try {
      await expect(
        exporter.exportDataset(
          request(target, "create", false, [{ ...row(1, "alpha", "1", true), label: null }]),
        ),
      ).rejects.toBeInstanceOf(ExportSchemaError);
      expect(await fixture.rows(target)).toEqual([]);
    } finally {
      await exporter.close();
      await fixture.drop(target);
    }
  });
}

async function labels(fixture: ExportFixture, target: ExportTarget): Promise<string[]> {
  const stored = await fixture.rows(target);
  return stored.map((row) => String(row.label));
}

function text(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
}

function isNull(value: unknown): boolean {
  return value === null || value === undefined;
}
