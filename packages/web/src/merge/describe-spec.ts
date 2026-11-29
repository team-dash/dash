import type { JoinType, MergeSpec } from "./contracts.ts";

const JOIN_LINE: Record<JoinType, string> = {
  inner: "Dash keeps only rows that match.",
  left: "Dash keeps every row from the first source.",
  full: "Dash keeps every row from both sources.",
};

/** Plain-language lines for a MergeSpec. The model shows these lines to the user. */
export function describeMergeSpec(
  spec: MergeSpec,
  names: { a: string; b: string },
  datasetName: string,
): string[] {
  const keys = spec.keys.map((key) => `Dash matches ${key.left} to ${key.right}.`);
  return [
    `Dash reads ${spec.sourceA.resource} from ${names.a}.`,
    `Dash reads ${spec.sourceB.resource} from ${names.b}.`,
    JOIN_LINE[spec.joinType],
    ...keys,
    `The new dataset is ${datasetName}.`,
  ];
}
