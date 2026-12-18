import type { JoinType, MergePlan, MergeSpec } from "./contracts.ts";

const JOIN_LINE: Record<JoinType, string> = {
  inner: "Dash keeps only rows that match.",
  left: "Dash keeps every row from the first source.",
  full: "Dash keeps every row from both sources.",
};

function isPlan(spec: MergeSpec | MergePlan): spec is MergePlan {
  return "version" in spec && spec.version === 2;
}

/** Plain-language lines for a MergeSpec. The model shows these lines to the user. */
export function describeMergeSpec(
  spec: MergeSpec | MergePlan,
  names: { a: string; b: string } | Record<string, string>,
  datasetName: string,
): string[] {
  if (isPlan(spec)) return describePlan(spec, names as Record<string, string>, datasetName);
  const pair = names as { a: string; b: string };
  const keys = spec.keys.map((key) => `Dash matches ${key.left} to ${key.right}.`);
  return [
    `Dash reads ${spec.sourceA.resource} from ${pair.a}.`,
    `Dash reads ${spec.sourceB.resource} from ${pair.b}.`,
    JOIN_LINE[spec.joinType],
    ...keys,
    ...normalizeLines(spec.keyNormalize),
    `The new dataset is ${datasetName}.`,
    engineLine(spec.engine),
  ];
}

function normalizeLines(normalize: { trim?: boolean; lower?: boolean } | undefined): string[] {
  const lines: string[] = [];
  if (normalize?.trim) lines.push("Dash trims each join key.");
  if (normalize?.lower) lines.push("Dash compares each join key in lower case.");
  return lines;
}

function engineLine(engine: "auto" | "memory" | "duckdb" | undefined): string {
  if (engine === "duckdb") return "Dash uses the DuckDB engine.";
  if (engine === "memory") return "Dash uses the in-memory engine.";
  return "Dash picks the engine from the row count.";
}

function describePlan(spec: MergePlan, names: Record<string, string>, datasetName: string): string[] {
  const sources = spec.sources.map(
    (source) => `Dash reads ${source.resource} from ${names[source.alias] ?? source.alias} as ${source.alias}.`,
  );
  const steps = spec.steps.map((step, index) => {
    const name = step.as ?? `Step ${index + 1}`;
    if (step.op === "union") return `${name} stacks ${step.inputs.join(", ")}.`;
    const keys = step.keys.map((key) => `Dash matches ${key.left} to ${key.right}.`);
    return [`${name} joins ${step.left} to ${step.right}.`, JOIN_LINE[step.joinType], ...keys, ...normalizeLines(step.keyNormalize)].join(" ");
  });
  return [...sources, ...steps, `The new dataset is ${datasetName}.`, engineLine(spec.engine)];
}
