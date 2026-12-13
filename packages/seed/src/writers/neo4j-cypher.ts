/** Rows in one UNWIND. Neo4j sends the batch in one round trip. */
export const NEO4J_UNWIND_BATCH = 500;

/** Property that marks a node this seed created. A re-run deletes only these nodes. */
export const SEED_PROPERTY = "_dash_seed";

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function quoteNeo4jName(name: string): string {
  if (!NAME.test(name)) throw new Error(`Unsafe identifier: ${name}`);
  return `\`${name}\``;
}

/** True when the node belongs to this seed. */
export function markerEquals(variable: string): string {
  quoteNeo4jName(variable);
  return `${variable}.${quoteNeo4jName(SEED_PROPERTY)} = $seed`;
}

/** Create one batch of nodes and set the seed marker after the row properties. */
export function insertNodesCypher(label: string): string {
  const quoted = quoteNeo4jName(label);
  return `UNWIND $rows AS row CREATE (n:${quoted}) SET n = row SET n.${quoteNeo4jName(SEED_PROPERTY)} = $seed`;
}

/** Delete only nodes that carry the seed marker. Other nodes with the label stay. */
export function deleteSeededNodesCypher(label: string): string {
  const quoted = quoteNeo4jName(label);
  return `MATCH (n:${quoted}) WHERE ${markerEquals("n")} WITH n LIMIT 1000 DETACH DELETE n RETURN count(*) AS n`;
}

/** Count only nodes that carry the seed marker. */
export function countSeededNodesCypher(label: string): string {
  const quoted = quoteNeo4jName(label);
  return `MATCH (n:${quoted}) WHERE ${markerEquals("n")} RETURN count(n) AS n`;
}

/**
 * True when a delete batch removed no nodes.
 * A missing count is `NaN`. That result must stop the loop.
 */
export function deleteBatchFinished(count: number): boolean {
  return !Number.isFinite(count) || count <= 0;
}

/** Split rows into UNWIND batches. */
export function unwindBatches<T>(rows: readonly T[], batch = NEO4J_UNWIND_BATCH): T[][] {
  if (!Number.isInteger(batch) || batch < 1) throw new Error("Unsafe batch size");
  const groups: T[][] = [];
  for (let start = 0; start < rows.length; start += batch) {
    groups.push(rows.slice(start, start + batch));
  }
  return groups;
}
