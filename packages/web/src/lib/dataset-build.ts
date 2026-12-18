import type { JoinType, KeyCoercion } from "@dash/core";

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const RESERVED = new Set(["__proto__", "constructor", "prototype"]);
const ALIASES = ["a", "b", "c", "d", "e", "f", "g", "h"] as const;
const MAX_COLUMNS = 64;

export interface DraftSource {
  alias: string;
  dataSourceId: string;
  resource: string;
  columns: string[];
}

export interface DraftKey {
  left: string;
  right: string;
}

export interface DraftJoin {
  op: "join";
  left: string;
  right: string;
  joinType: JoinType;
  keys: DraftKey[];
  keyCoercion: KeyCoercion;
  trim: boolean;
  lower: boolean;
}

export interface DraftUnion {
  op: "union";
  inputs: string[];
}

export type DraftStep = DraftJoin | DraftUnion;

export interface BuilderState {
  name: string;
  sources: DraftSource[];
  steps: DraftStep[];
  acknowledge: boolean;
  overwrite: boolean;
}

export function sourceAlias(index: number): string {
  return ALIASES[index] ?? `s${index + 1}`;
}

export function stepName(index: number): string {
  return `s${index + 1}`;
}

export function resourceId(resource: { name: string; namespace?: string }): string {
  return resource.namespace ? `${resource.namespace}.${resource.name}` : resource.name;
}

function blankSource(index: number): DraftSource {
  return { alias: sourceAlias(index), dataSourceId: "", resource: "", columns: [] };
}

export function blankJoin(left: string, right: string): DraftJoin {
  return {
    op: "join",
    left,
    right,
    joinType: "inner",
    keys: [{ left: "", right: "" }],
    keyCoercion: "strict",
    trim: false,
    lower: false,
  };
}

export function initialBuilderState(): BuilderState {
  return {
    name: "",
    acknowledge: false,
    overwrite: false,
    sources: [blankSource(0), blankSource(1)],
    steps: [blankJoin("a", "b")],
  };
}

export function addSource(state: BuilderState): BuilderState {
  if (state.sources.length >= ALIASES.length) return state;
  return { ...state, sources: [...state.sources, blankSource(state.sources.length)] };
}

/** Drop one source and start the steps again. Aliases stay a, b, c. */
export function removeSource(state: BuilderState, index: number): BuilderState {
  if (state.sources.length <= 2) return state;
  const sources = state.sources
    .filter((_, item) => item !== index)
    .map((source, item) => ({ ...source, alias: sourceAlias(item) }));
  return {
    ...state,
    sources,
    steps: [blankJoin(sources[0]!.alias, sources[1]!.alias)],
    acknowledge: false,
  };
}

function usable(name: string): boolean {
  return IDENTIFIER.test(name) && !RESERVED.has(name);
}

function outputName(preferred: string, alias: string, taken: Set<string>): string | null {
  const choices = taken.has(preferred.toLowerCase()) ? [`${alias}_${preferred}`] : [preferred];
  for (const choice of choices) {
    if (!usable(choice) || taken.has(choice.toLowerCase())) continue;
    taken.add(choice.toLowerCase());
    return choice;
  }
  return null;
}

interface NamedColumn {
  output: string;
  from: string;
  column: string;
}

function joinColumns(leftName: string, leftCols: readonly string[], rightName: string, rightCols: readonly string[], keys: readonly DraftKey[]): NamedColumn[] | string {
  const taken = new Set<string>();
  const keyNames = new Set(keys.flatMap((key) => [key.left, key.right]));
  const ordered = (cols: readonly string[]) => [
    ...cols.filter((column) => keyNames.has(column)),
    ...cols.filter((column) => !keyNames.has(column)),
  ];
  const columns: NamedColumn[] = [];
  for (const [from, cols] of [
    [leftName, ordered(leftCols.filter(usable))],
    [rightName, ordered(rightCols.filter(usable))],
  ] as const) {
    for (const column of cols) {
      const output = outputName(column, from, taken);
      if (!output) continue;
      columns.push({ output, from, column });
      if (columns.length === MAX_COLUMNS) return columns;
    }
  }
  if (columns.length === 0) return "A step has no column Dash can keep.";
  return columns;
}

function cleanKeys(step: DraftJoin): DraftKey[] | string {
  const keys = step.keys.filter((key) => key.left && key.right);
  if (keys.length === 0) return "Pick a join key.";
  if (keys.length > 8) return "Use at most 8 join keys.";
  for (const key of keys) {
    if (!usable(key.left) || !usable(key.right)) return "Pick a column for each key.";
  }
  return keys;
}

function keyNormalize(step: DraftJoin): { trim?: true; lower?: true } | undefined {
  if (!step.trim && !step.lower) return undefined;
  return {
    ...(step.trim ? { trim: true as const } : {}),
    ...(step.lower ? { lower: true as const } : {}),
  };
}

/** Column names one join side can use. Earlier steps use their output names. */
export function columnsFor(sources: readonly DraftSource[], steps: readonly DraftStep[], stepIndex: number, input: string): string[] {
  const known = new Map<string, string[]>();
  for (const source of sources) known.set(source.alias, source.columns.filter(usable));
  for (let index = 0; index < stepIndex; index += 1) {
    const step = steps[index];
    if (!step) continue;
    const name = stepName(index);
    if (step.op === "union") {
      const names = new Set<string>();
      for (const item of step.inputs) {
        for (const column of known.get(item) ?? []) names.add(column);
      }
      known.set(name, [...names]);
      continue;
    }
    const built = joinColumns(step.left, known.get(step.left) ?? [], step.right, known.get(step.right) ?? [], step.keys);
    known.set(name, Array.isArray(built) ? built.map((column) => column.output) : []);
  }
  return known.get(input) ?? [];
}

export function availableInputs(sources: readonly DraftSource[], stepIndex: number): { value: string; label: string }[] {
  const inputs = sources.map((source) => ({
    value: source.alias,
    label: `Source ${source.alias.toUpperCase()}`,
  }));
  for (let index = 0; index < stepIndex; index += 1) {
    inputs.push({ value: stepName(index), label: `Step ${index + 1}` });
  }
  return inputs;
}

/**
 * Build a two-source spec or a version 2 plan.
 * The caller sends this object to the preview and the save routes.
 */
export function buildMergeDraft(
  sources: readonly DraftSource[],
  steps: readonly DraftStep[],
): { ok: true; spec: Record<string, unknown> } | { ok: false; message: string } {
  if (sources.length < 2) return { ok: false, message: "Pick two or more sources." };
  if (sources.length > ALIASES.length) return { ok: false, message: "Use at most 8 sources." };
  if (steps.length < 1) return { ok: false, message: "Add a step." };
  if (steps.length > 8) return { ok: false, message: "Use at most 8 steps." };
  for (const source of sources) {
    if (!source.dataSourceId || !source.resource) return { ok: false, message: "Pick a resource for each source." };
  }
  const seen = new Set<string>();
  for (const source of sources) {
    const id = `${source.dataSourceId}\u0000${source.resource}`;
    if (seen.has(id)) return { ok: false, message: "Use each resource once." };
    seen.add(id);
  }

  const first = steps[0];
  if (sources.length === 2 && steps.length === 1 && first?.op === "join" && first.left === sources[0]?.alias && first.right === sources[1]?.alias) {
    const keys = cleanKeys(first);
    if (typeof keys === "string") return { ok: false, message: keys };
    const columns = joinColumns(sources[0]!.alias, sources[0]!.columns, sources[1]!.alias, sources[1]!.columns, keys);
    if (typeof columns === "string") return { ok: false, message: columns };
    const normalize = keyNormalize(first);
    return {
      ok: true,
      spec: {
        sourceA: { dataSourceId: sources[0]!.dataSourceId, resource: sources[0]!.resource },
        sourceB: { dataSourceId: sources[1]!.dataSourceId, resource: sources[1]!.resource },
        joinType: first.joinType,
        keys,
        columns: columns.map((column) => ({
          output: column.output,
          source: column.from === sources[0]!.alias ? "a" : "b",
          column: column.column,
        })),
        keyCoercion: first.keyCoercion,
        ...(normalize ? { keyNormalize: normalize } : {}),
      },
    };
  }

  const defined = new Set(sources.map((source) => source.alias));
  const known = new Map(sources.map((source) => [source.alias, source.columns.filter(usable)]));
  const planSteps: Record<string, unknown>[] = [];
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]!;
    const name = stepName(index);
    const last = index === steps.length - 1;
    if (step.op === "union") {
      if (step.inputs.length < 2) return { ok: false, message: "A union needs two or more inputs." };
      if (step.inputs.some((input) => !defined.has(input))) return { ok: false, message: "A union input is not ready." };
      const names = new Set<string>();
      for (const input of step.inputs) {
        for (const column of known.get(input) ?? []) names.add(column);
      }
      known.set(name, [...names]);
      defined.add(name);
      planSteps.push({ op: "union", ...(last ? {} : { as: name }), inputs: step.inputs });
      continue;
    }
    if (!defined.has(step.left) || !defined.has(step.right)) return { ok: false, message: "Pick both sides of the join." };
    if (step.left === step.right) return { ok: false, message: "A join needs two different inputs." };
    const keys = cleanKeys(step);
    if (typeof keys === "string") return { ok: false, message: keys };
    const columns = joinColumns(step.left, known.get(step.left) ?? [], step.right, known.get(step.right) ?? [], keys);
    if (typeof columns === "string") return { ok: false, message: columns };
    known.set(name, columns.map((column) => column.output));
    defined.add(name);
    const normalize = keyNormalize(step);
    planSteps.push({
      op: "join",
      ...(last ? {} : { as: name }),
      left: step.left,
      right: step.right,
      joinType: step.joinType,
      keys,
      columns: columns.map((column) => ({ output: column.output, from: column.from, column: column.column })),
      keyCoercion: step.keyCoercion,
      ...(normalize ? { keyNormalize: normalize } : {}),
    });
  }

  return {
    ok: true,
    spec: {
      version: 2,
      sources: sources.map((source) => ({
        alias: source.alias,
        dataSourceId: source.dataSourceId,
        resource: source.resource,
      })),
      steps: planSteps,
    },
  };
}
