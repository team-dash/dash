import type { AdapterSchema, DataAdapter, MergeQuality } from "@dash/core";
import { describe, expect, it } from "vitest";
import type {
  ExportPreferences,
  MergeAdapters,
  MergeExecuteOptions,
  MergeResult,
  MergePlan,
  MergeSpec,
  MergeSpecInput,
} from "./contracts.ts";
import { MergeSpecError } from "./errors.ts";
import { createMergeTools, type MergeToolDeps } from "./tools.ts";

const customers: AdapterSchema = {
  kind: "postgres",
  resources: [
    {
      name: "customers",
      kind: "table",
      columns: [
        { name: "email", type: "text", nullable: false },
        { name: "name", type: "text", nullable: true },
      ],
    },
  ],
};

const orders: AdapterSchema = {
  kind: "bigquery",
  resources: [
    {
      name: "orders",
      kind: "table",
      columns: [
        { name: "email", type: "string", nullable: false },
        { name: "total", type: "integer", nullable: false },
      ],
    },
  ],
};

function spec(overrides: Partial<MergeSpecInput> = {}): MergeSpecInput {
  return {
    sourceA: { dataSourceId: "pg", resource: "customers" },
    sourceB: { dataSourceId: "bq", resource: "orders" },
    joinType: "inner",
    keys: [{ left: "email", right: "email" }],
    columns: [
      { output: "email", source: "a", column: "email" },
      { output: "name", source: "a", column: "name" },
      { output: "total", source: "b", column: "total" },
    ],
    ...overrides,
  };
}

function validated(input: MergeSpecInput = spec()): MergeSpec {
  return {
    sourceA: input.sourceA,
    sourceB: input.sourceB,
    joinType: input.joinType,
    keys: [...input.keys],
    columns: input.columns.map((column) => ({ ...column })),
    filters: [...(input.filters ?? [])],
    dedupe: input.dedupe ?? "all",
    keyCoercion: input.keyCoercion ?? "strict",
    outputSchema: input.columns.map((column) => ({
      name: column.output,
      type: "string",
      nullable: true,
    })),
  };
}

function calmQuality(blocked = false): MergeQuality {
  const side = {
    rows: 1,
    matchedRows: 1,
    matchPercent: 100 as number | null,
    unmatchedRows: 0,
    unmatchedKeys: [] as string[],
    distinctKeys: 1,
    duplicateKeys: 0,
    nullKeys: 0,
    emptyKeys: 0,
  };
  return {
    left: side,
    right: { ...side },
    fanOut: blocked ? 2 : 1,
    maxMatchesPerKey: blocked ? 4 : 1,
    outputRows: blocked ? 2 : 1,
    leftRows: 1,
    guard: {
      blocked,
      maxRatio: 1.5,
      fanOut: blocked ? 2 : 1,
      manyToMany: false,
      reasons: blocked ? ["The fan-out ratio is 2. The limit is 1.5."] : [],
    },
  };
}

function previewResult(patch: Partial<MergeResult> = {}): MergeResult {
  return {
    schema: validated().outputSchema,
    rows: [{ email: "a@x", name: "Ada", total: 5 }],
    rowCount: 1,
    truncated: false,
    outputLimit: 100_000,
    quality: calmQuality(),
    engine: "memory",
    engineFallback: false,
    ...patch,
  };
}

function harness(options?: {
  failValidate?: MergeSpecError;
  failExecute?: Error;
  /** Throw `failExecute` on the run, after the preview succeeds. */
  failOnRun?: boolean;
  preferences?: ExportPreferences;
  result?: MergeResult;
  /** One result for each execute call. The first call is 1. */
  resultForCall?: (call: number) => MergeResult;
}) {
  const calls: string[] = [];
  const executeOptions: MergeExecuteOptions[] = [];
  const imported: string[] = [];
  const truncations: boolean[] = [];
  let executeCount = 0;
  const removed: string[] = [];
  const exported: string[] = [];
  const proposals = new Map<string, { id: string; name: string; spec: MergeSpec | MergePlan; summary: string[]; createdAt: string }>();
  const datasets = new Map<string, { id: string; name: string }>();
  let datasetSeq = 0;
  const preferences = options?.preferences ?? { providerId: "wh", providerLabel: "Warehouse" };
  const deps: MergeToolDeps = {
    catalog: {
      async listSources() {
        calls.push("list");
        return [
          { id: "pg", name: "Fernway", kind: "postgres" },
          { id: "bq", name: "Marketing", kind: "bigquery" },
        ];
      },
      async loadSchema(id) {
        calls.push(`schema:${id}`);
        if (id === "missing") throw new Error("Data source not found");
        return id === "bq" ? orders : customers;
      },
      async sample(id, resource) {
        calls.push(`sample:${id}:${resource}`);
        return {
          resource,
          columns: [{ name: "email", type: "text", nullable: false }],
          rows: [{ email: "a@x" }],
          truncated: false,
        };
      },
    },
    runtime: {
      validateMergeSpec(input) {
        calls.push("validate");
        if (options?.failValidate) throw options.failValidate;
        if ("version" in input && input.version === 2) {
          const plan = input as MergePlan;
          return {
            version: 2 as const,
            sources: plan.sources.map((source) => ({ ...source })),
            steps: plan.steps.map((step) =>
              step.op === "union"
                ? { ...step, provenance: step.provenance ?? "_source", dedupe: step.dedupe ?? "all" }
                : {
                    ...step,
                    filters: [...(step.filters ?? [])],
                    dedupe: step.dedupe ?? "all",
                    keyCoercion: step.keyCoercion ?? "strict",
                  },
            ),
            outputSchema: [{ name: "_source", type: "string", nullable: false }],
          } satisfies MergePlan;
        }
        const pair = input as MergeSpecInput;
        if (pair.columns.some((column) => column.output.toLowerCase() === "email" && pair.columns.filter((item) => item.output.toLowerCase() === "email").length > 1)) {
          throw new MergeSpecError("ambiguous", "Two columns use the same output name.", [
            { path: "columns.1.output", message: "Two columns use the same output name." },
          ]);
        }
        return validated(pair);
      },
      async executeMerge(spec, _adapters, execute) {
        calls.push("execute");
        if ("version" in spec && spec.version === 2) {
          const plan = spec as MergePlan;
          return previewResult({
            quality: {
              ...calmQuality(),
              steps: [
                {
                  name: "step 1",
                  op: "union",
                  union: {
                    inputs: plan.sources.map((source) => ({ name: source.alias, rows: 1 })),
                    outputRows: 1,
                    droppedRows: 0,
                  },
                },
              ],
            },
          });
        }
        if (execute) executeOptions.push(execute);
        const previews = calls.filter((call) => call === "execute").length;
        if (options?.failExecute && (!options.failOnRun || previews > 1)) throw options.failExecute;
        executeCount += 1;
        if (options?.resultForCall) return options.resultForCall(executeCount);
        return options?.result ?? previewResult();
      },
    },
    async openAdapters() {
      calls.push("open");
      return { a: {} as DataAdapter, b: {} as DataAdapter };
    },
    proposals: {
      async save(proposal) {
        proposals.set(proposal.id, proposal);
      },
      async get(id) {
        return proposals.get(id) ?? null;
      },
    },
    importer: {
      async importDataset(input) {
        calls.push("import");
        truncations.push(input.truncated);
        datasetSeq += 1;
        const dataset = {
          id: `ds${datasetSeq}`,
          name: input.name,
          columns: input.result.schema,
          rowCount: input.result.rowCount,
          truncated: input.truncated,
          sample: input.result.rows,
          provenance: input.provenance,
          createdAt: "2026-11-29T00:00:00.000Z",
        };
        datasets.set(dataset.id, { id: dataset.id, name: dataset.name });
        imported.push(dataset.name);
        return dataset;
      },
      async listDatasets() {
        return [...datasets.values()].map((dataset) => ({
          id: dataset.id,
          name: dataset.name,
          columns: [],
          rowCount: 1,
          truncated: false,
          sample: [],
          provenance: {
            spec: validated(),
            leftDataSourceId: "pg",
            rightDataSourceId: "bq",
            leftDataSourceName: "Fernway",
            rightDataSourceName: "Marketing",
          },
          createdAt: "2026-11-29T00:00:00.000Z",
        }));
      },
      async getDataset(id) {
        const found = datasets.get(id);
        if (!found) return null;
        const listed = await this.listDatasets();
        return listed.find((dataset) => dataset.id === id) ?? null;
      },
      async removeDataset(id) {
        removed.push(id);
        datasets.delete(id);
      },
    },
    exporter: {
      async exportDataset(input) {
        calls.push("export");
        exported.push(input.providerId);
        return {
          datasetId: input.datasetId,
          providerId: input.providerId,
          providerLabel: input.providerLabel,
          rowCount: 1,
          exportedAt: "2026-11-29T00:00:00.000Z",
        };
      },
    },
    preferences: {
      async read() {
        return preferences;
      },
    },
    async sourceName(id) {
      return id === "bq" ? "Marketing" : "Fernway";
    },
    datasetUrl: (id) => `https://dash.example.com/datasets#${id}`,
  };
  return { tools: createMergeTools(deps), calls, executeOptions, imported, removed, exported, proposals, truncations };
}

describe("merge tools", () => {
  it("lists sources, then returns a schema and a sample", async () => {
    const { tools, calls } = harness();
    const listed = await tools.describeSources({});
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.sources.map((source) => source.id)).toEqual(["pg", "bq"]);
    expect(listed.hint).toContain("mergeSpecSchema");
    expect(JSON.stringify(listed.mergeSpecSchema)).toContain("sourceA");
    expect(JSON.stringify(listed.mergeSpecSchema)).toContain("joinType");

    const described = await tools.describeSources({
      dataSourceIds: ["pg"],
      resources: [{ dataSourceId: "pg", resource: "customers" }],
    });
    expect(described.ok).toBe(true);
    if (!described.ok) return;
    expect(described.sources[0]?.schema?.resources[0]?.name).toBe("customers");
    expect(described.sources[0]?.samples?.[0]?.rows).toEqual([{ email: "a@x" }]);
    expect(described.mergeSpecSchema).toBe(listed.mergeSpecSchema);
    expect(calls).toContain("sample:pg:customers");
  });

  it("returns a model-readable error when a source is missing", async () => {
    const { tools } = harness();
    const result = await tools.describeSources({ dataSourceIds: ["missing"] });
    expect(result).toMatchObject({ ok: false, code: "source_not_found" });
  });

  it("previews a version 2 union and keeps each source", async () => {
    const { tools, calls } = harness();
    const result = await tools.proposeMerge({
      spec: {
        version: 2,
        sources: [
          { alias: "people", dataSourceId: "pg", resource: "customers" },
          { alias: "accounts", dataSourceId: "bq", resource: "orders" },
        ],
        steps: [{ op: "union", inputs: ["people", "accounts"] }],
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.summary).toContain("Dash reads customers from Fernway as people.");
    expect(result.summary).toContain("Step 1 stacks people, accounts.");
    expect(calls).toContain("schema:pg");
    expect(calls).toContain("schema:bq");
    expect(result.quality.steps).toEqual([
      expect.objectContaining({ op: "union", name: "step 1" }),
    ]);
    expect(calls).not.toContain("import");
  });

  it("validates a model spec and returns a preview without importing", async () => {
    const { tools, calls, executeOptions, imported } = harness();
    const result = await tools.proposeMerge({ spec: spec() });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.summary).toEqual([
      "Dash reads customers from Fernway.",
      "Dash reads orders from Marketing.",
      "Dash keeps only rows that match.",
      "Dash matches email to email.",
      "The new dataset is customers and orders.",
      "Dash picks the engine from the row count.",
    ]);
    expect(result.preview.rows).toEqual([{ email: "a@x", name: "Ada", total: 5 }]);
    expect(result.preview.truncated).toBe(false);
    expect(result.preview.outputLimit).toBe(100_000);
    expect(result.engine).toBe("memory");
    expect(result.engineFallback).toBe(false);
    expect(result.quality.guard).toMatchObject({ blocked: false, maxRatio: 1.5 });
    expect(result.next).toContain("confirmed true");
    expect(executeOptions).toEqual([]);
    expect(result.preview.rows.length).toBeLessThanOrEqual(8);
    expect(calls).not.toContain("import");
    expect(imported).toEqual([]);
  });

  it("returns an invalid spec to the model and does not preview it", async () => {
    const { tools, calls } = harness({
      failValidate: new MergeSpecError("invalid", "Column total is not on orders.", [
        { path: "columns.2.column", message: "Column total is not on orders." },
      ]),
    });
    const result = await tools.proposeMerge({ spec: spec() });
    expect(result).toMatchObject({
      ok: false,
      code: "invalid_spec",
      issues: [{ path: "columns.2.column", message: "Column total is not on orders." }],
    });
    if (result.ok) return;
    expect(result.message).toBe(
      [
        "The merge spec is invalid.",
        "Fix the spec and try again.",
        "columns.2.column: Column total is not on orders.",
      ].join("\n"),
    );
    expect(calls).not.toContain("execute");
    expect(calls).not.toContain("import");
  });

  it("returns an ambiguous spec to the model", async () => {
    const { tools } = harness();
    const result = await tools.proposeMerge({
      spec: spec({
        columns: [
          { output: "email", source: "a", column: "email" },
          { output: "Email", source: "b", column: "email" },
        ],
      }),
    });
    expect(result).toMatchObject({ ok: false, code: "ambiguous_spec" });
  });

  it("reports a missing proposal", async () => {
    const { tools, calls } = harness();
    const result = await tools.runMerge({ proposalId: "missing", confirmed: true });
    expect(result).toMatchObject({ ok: false, code: "proposal_not_found" });
    expect(calls).not.toContain("import");
  });

  it("refuses to run a merge until the user confirms it", async () => {
    const { tools, calls } = harness();
    const proposed = await tools.proposeMerge({ spec: spec(), name: "People" });
    if (!proposed.ok) throw new Error("expected a proposal");
    const refused = await tools.runMerge({ proposalId: proposed.proposalId, confirmed: false });
    expect(refused).toMatchObject({ ok: false, code: "confirmation_required" });
    expect(calls.filter((call) => call === "execute")).toHaveLength(1);
    expect(calls).not.toContain("import");
  });

  it("imports the confirmed proposal and returns the dataset id", async () => {
    const { tools } = harness();
    const proposed = await tools.proposeMerge({ spec: spec(), name: "People" });
    if (!proposed.ok) throw new Error("expected a proposal");
    const ran = await tools.runMerge({ proposalId: proposed.proposalId, confirmed: true });
    expect(ran).toMatchObject({
      ok: true,
      name: "People",
      datasetId: "ds1",
      datasetUrl: "https://dash.example.com/datasets#ds1",
    });
  });

  it("does not replace a dataset until the user confirms the overwrite", async () => {
    const { tools, removed } = harness();
    const first = await tools.proposeMerge({ spec: spec(), name: "People" });
    if (!first.ok) throw new Error("expected a proposal");
    await tools.runMerge({ proposalId: first.proposalId, confirmed: true });
    const second = await tools.proposeMerge({ spec: spec(), name: "People" });
    if (!second.ok) throw new Error("expected a proposal");
    const blocked = await tools.runMerge({ proposalId: second.proposalId, confirmed: true });
    expect(blocked).toMatchObject({ ok: false, code: "overwrite_required", datasetId: "ds1" });
    expect(removed).toEqual([]);
    const replaced = await tools.runMerge({ proposalId: second.proposalId, confirmed: true, overwrite: true });
    expect(replaced.ok).toBe(true);
    expect(removed).toEqual(["ds1"]);
    if (!replaced.ok) return;
    expect(replaced.datasetId).not.toBe("ds1");
  });

  it("does not import when the merge fails", async () => {
    const { tools, imported } = harness({
      failExecute: new Error("The source is offline."),
      failOnRun: true,
    });
    const proposed = await tools.proposeMerge({ spec: spec(), name: "People" });
    if (!proposed.ok) throw new Error("expected a proposal");
    const ran = await tools.runMerge({ proposalId: proposed.proposalId, confirmed: true });
    expect(ran).toMatchObject({ ok: false, code: "merge_failed", message: "The source is offline." });
    expect(imported).toEqual([]);
  });

  it("exports to the preferred provider unless the caller overrides it", async () => {
    const { tools, exported } = harness();
    const proposed = await tools.proposeMerge({ spec: spec(), name: "People" });
    if (!proposed.ok) throw new Error("expected a proposal");
    const ran = await tools.runMerge({ proposalId: proposed.proposalId, confirmed: true });
    if (!ran.ok) throw new Error("expected a dataset");
    const preferred = await tools.exportDataset({ datasetId: ran.datasetId });
    expect(preferred).toMatchObject({ ok: true, providerId: "wh", providerLabel: "Warehouse" });
    const override = await tools.exportDataset({
      datasetId: ran.datasetId,
      providerId: "other",
      providerLabel: "Other",
    });
    expect(override).toMatchObject({ ok: true, providerId: "other", providerLabel: "Other" });
    expect(exported).toEqual(["wh", "other"]);
  });

  it("returns quality and blocks a save until the user agrees", async () => {
    const { tools, calls } = harness({ result: previewResult({ quality: calmQuality(true), rowCount: 2 }) });
    const proposed = await tools.proposeMerge({ spec: spec(), name: "People" });
    if (!proposed.ok) throw new Error("expected a proposal");
    expect(proposed.quality.guard).toMatchObject({ blocked: true, reasons: ["The fan-out ratio is 2. The limit is 1.5."] });
    const blocked = await tools.runMerge({ proposalId: proposed.proposalId, confirmed: true });
    expect(blocked).toMatchObject({
      ok: false,
      code: "fan_out_guard",
      quality: { guard: { blocked: true } },
    });
    expect(calls).not.toContain("import");
    const ran = await tools.runMerge({ proposalId: proposed.proposalId, confirmed: true, acknowledgeGuard: true });
    expect(ran).toMatchObject({ ok: true, quality: { fanOut: 2, guard: { blocked: true } } });
    expect(calls).toContain("import");
  });

  it("does not remove an existing dataset when the fan-out guard blocks the save", async () => {
    const { tools, removed } = harness({
      resultForCall(call) {
        return previewResult({ quality: calmQuality(call >= 3) });
      },
    });
    const first = await tools.proposeMerge({ spec: spec(), name: "People" });
    if (!first.ok) throw new Error("expected a proposal");
    const saved = await tools.runMerge({ proposalId: first.proposalId, confirmed: true });
    expect(saved.ok).toBe(true);
    const second = await tools.proposeMerge({ spec: spec(), name: "People" });
    if (!second.ok) throw new Error("expected a proposal");
    const blocked = await tools.runMerge({
      proposalId: second.proposalId,
      confirmed: true,
      overwrite: true,
    });
    expect(blocked).toMatchObject({ ok: false, code: "fan_out_guard" });
    expect(removed).toEqual([]);
  });

  it("stores truncated from the merge result, not from a 1000 row count", async () => {
    const under = harness({ result: previewResult({ rowCount: 1000, truncated: false, outputLimit: 100_000 }) });
    const proposed = await under.tools.proposeMerge({ spec: spec(), name: "People" });
    if (!proposed.ok) throw new Error("expected a proposal");
    const ran = await under.tools.runMerge({ proposalId: proposed.proposalId, confirmed: true });
    expect(ran).toMatchObject({ ok: true, truncated: false, rowCount: 1000 });
    expect(under.truncations).toEqual([false]);

    const full = harness({ result: previewResult({ rowCount: 100_000, truncated: true, outputLimit: 100_000 }) });
    const again = await full.tools.proposeMerge({ spec: spec(), name: "Capped" });
    if (!again.ok) throw new Error("expected a proposal");
    const saved = await full.tools.runMerge({ proposalId: again.proposalId, confirmed: true });
    expect(saved).toMatchObject({ ok: true, truncated: true, rowCount: 100_000 });
    expect(full.truncations).toEqual([true]);
  });

  it("returns ranked join keys as JSON", async () => {
    const { tools } = harness();
    const result = await tools.suggestJoinKeys({
      left: { dataSourceId: "pg", resource: "customers" },
      right: { dataSourceId: "bq", resource: "orders" },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.suggestions[0]).toMatchObject({ left: "email", right: "email", rank: 1, keyCoercion: "strict" });
    expect(result.sampleRows).toEqual({ left: 1, right: 1 });
    expect(result.suggestions[0]?.score).toBeGreaterThan(0);
  });

  it("returns a stable error code when the key request is not valid", async () => {
    const { tools } = harness();
    const empty = await tools.suggestJoinKeys({});
    expect(empty).toMatchObject({ ok: false, code: "invalid_request" });
    expect(empty.ok === false && empty.message.length > 0).toBe(true);
    const missing = await tools.suggestJoinKeys({
      left: { dataSourceId: "missing", resource: "customers" },
      right: { dataSourceId: "bq", resource: "orders" },
    });
    expect(missing).toMatchObject({ ok: false, code: "source_not_found" });
    const unknown = await tools.suggestJoinKeys({
      left: { dataSourceId: "pg", resource: "nope" },
      right: { dataSourceId: "bq", resource: "orders" },
    });
    expect(unknown).toMatchObject({ ok: false, code: "resource_not_found" });
  });

  it("asks for a provider when the user has no preference and no override", async () => {
    const { tools } = harness({ preferences: { providerId: null, providerLabel: null } });
    const proposed = await tools.proposeMerge({ spec: spec(), name: "People" });
    if (!proposed.ok) throw new Error("expected a proposal");
    const ran = await tools.runMerge({ proposalId: proposed.proposalId, confirmed: true });
    if (!ran.ok) throw new Error("expected a dataset");
    const result = await tools.exportDataset({ datasetId: ran.datasetId });
    expect(result).toMatchObject({ ok: false, code: "provider_required" });
  });
});

