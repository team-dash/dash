import {
  type AdapterQuery,
  type AdapterQueryResult,
  type AdapterSchema,
  type ConnectionTestResult,
  type DataAdapter,
  type Neo4jConnectionConfig,
  QueryValidationError,
} from "@dash/core";
import neo4j, { type Driver } from "neo4j-driver";
import { compileRead } from "./cypher.ts";
import {
  CYPHER_QUERY_TIMEOUT_MS,
  assertReadOnlyCypher,
  assertReadPlan,
  cypherRowLimit,
  normalizeCypherParameters,
} from "./read-cypher.ts";
import {
  type Neo4jTarget,
  neo4jPublicSummary,
  resolveNeo4jTarget,
  scrubSecrets,
  secretsFrom,
} from "./connection.ts";
import {
  type NodePropertyRow,
  type RelationshipPropertyRow,
  buildSchema,
  graphName,
  labelsForNodeType,
  stringList,
} from "./schema.ts";
import { assignPlain, isSafeKey, plainRecord, toPlain } from "./values.ts";

const LABEL_CYPHER = "CALL db.labels() YIELD label RETURN label";
const NODE_CYPHER = `
CALL db.schema.nodeTypeProperties()
YIELD nodeLabels, nodeType, propertyName, propertyTypes, mandatory
RETURN nodeLabels, nodeType, propertyName, propertyTypes, mandatory
`;
const RELATIONSHIP_TYPE_CYPHER =
  "CALL db.relationshipTypes() YIELD relationshipType RETURN relationshipType";
const RELATIONSHIP_CYPHER = `
CALL db.schema.relTypeProperties()
YIELD relType, propertyName, propertyTypes, mandatory
RETURN relType, propertyName, propertyTypes, mandatory
`;

interface CypherRecord {
  keys?: readonly PropertyKey[];
  get(key: string): unknown;
}

interface CypherResult {
  records: readonly CypherRecord[];
}

type ParameterMap = { [key: string]: unknown };

function bindValue(value: unknown): unknown {
  if (typeof value === "number" && Number.isInteger(value) && Number.isSafeInteger(value)) {
    return neo4j.int(value);
  }
  if (Array.isArray(value)) {
    return value.map((entry) => bindValue(entry));
  }
  return value;
}

function bindParameters(parameters: Record<string, unknown>): ParameterMap {
  const output: ParameterMap = {};
  for (const [key, value] of Object.entries(parameters)) {
    output[key] = key === "skip" || key === "limit" || /^v\d+$/.test(key) ? bindValue(value) : value;
  }
  return output;
}

const ENDPOINT_COLUMNS = ["startElementId", "startLabels", "endElementId", "endLabels"] as const;

function columnsFor(
  rows: Record<string, unknown>[],
  requested: string[] | undefined,
): AdapterQueryResult["columns"] {
  const names =
    requested && requested.length > 0
      ? requested
      : rows.reduce<string[]>((collected, row) => {
          for (const key of Object.keys(row)) {
            if (!collected.includes(key)) {
              collected.push(key);
            }
          }
          return collected;
        }, []);
  return names.map((name) => ({ name, type: "unknown", nullable: true }));
}

function addEndpoints(row: Record<string, unknown>, record: CypherRecord): void {
  assignPlain(row, "startElementId", toPlain(record.get("startElementId")));
  assignPlain(row, "startLabels", toPlain(record.get("startLabels")));
  assignPlain(row, "endElementId", toPlain(record.get("endElementId")));
  assignPlain(row, "endLabels", toPlain(record.get("endLabels")));
}

function rowFromKeys(record: CypherRecord): Record<string, unknown> {
  const row = plainRecord();
  for (const key of record.keys ?? []) {
    if (typeof key !== "string" || !isSafeKey(key)) {
      continue;
    }
    assignPlain(row, key, toPlain(record.get(key)));
  }
  return row;
}

function bindStatementParameters(parameters: Record<string, unknown>): ParameterMap {
  const output: ParameterMap = {};
  for (const [key, value] of Object.entries(parameters)) {
    output[key] = bindValue(value);
  }
  return output;
}

function rowFrom(value: unknown, columns: string[] | undefined): Record<string, unknown> {
  const plain = toPlain(value);
  if (columns && columns.length > 0) {
    const values = Array.isArray(plain) ? plain : [];
    const row = plainRecord();
    columns.forEach((name, index) => {
      assignPlain(row, name, values[index] ?? null);
    });
    return row;
  }
  if (plain !== null && typeof plain === "object" && !Array.isArray(plain)) {
    return plain as Record<string, unknown>;
  }
  return plainRecord();
}

function nodeRow(record: CypherRecord): NodePropertyRow {
  const nodeType = toPlain(record.get("nodeType"));
  const propertyName = toPlain(record.get("propertyName"));
  const mandatory = toPlain(record.get("mandatory"));
  return {
    labels: labelsForNodeType(stringList(toPlain(record.get("nodeLabels"))), nodeType),
    propertyName: typeof propertyName === "string" ? propertyName : null,
    propertyTypes: stringList(toPlain(record.get("propertyTypes"))),
    mandatory: mandatory === true,
  };
}

function relationshipRow(record: CypherRecord): RelationshipPropertyRow {
  const relationshipType = toPlain(record.get("relType"));
  const propertyName = toPlain(record.get("propertyName"));
  const mandatory = toPlain(record.get("mandatory"));
  return {
    relationshipType: typeof relationshipType === "string" ? relationshipType : null,
    propertyName: typeof propertyName === "string" ? propertyName : null,
    propertyTypes: stringList(toPlain(record.get("propertyTypes"))),
    mandatory: mandatory === true,
  };
}

function strings(result: CypherResult, key: string): string[] {
  return result.records.flatMap((record) => {
    const value = toPlain(record.get(key));
    return typeof value === "string" ? [value] : [];
  });
}

function cleanNames(values: readonly string[]): string[] {
  return values.flatMap((value) => {
    const name = graphName(value);
    return name ? [name] : [];
  });
}

/** Open a driver from a resolved target. The URI carries the TLS mode. */
export function createNeo4jDriver(target: Neo4jTarget): Driver {
  return neo4j.driver(target.uri, neo4j.auth.basic(target.user, target.password), {
    connectionTimeout: 10_000,
    connectionAcquisitionTimeout: 10_000,
    maxTransactionRetryTime: 5_000,
    maxConnectionPoolSize: 5,
    telemetryDisabled: true,
    userAgent: "dash",
    logging: neo4j.logging.console("error"),
  });
}

export class Neo4jAdapter implements DataAdapter {
  readonly kind = "neo4j" as const;
  #driver: Driver;
  #database: string;
  #secrets: readonly string[];
  #closed = false;

  constructor(driver: Driver, database: string, secrets: readonly string[] = []) {
    this.#driver = driver;
    this.#database = database;
    this.#secrets = secrets;
  }

  static fromConfig(config: Neo4jConnectionConfig): Neo4jAdapter {
    const target = resolveNeo4jTarget(config);
    return new Neo4jAdapter(createNeo4jDriver(target), target.database, secretsFrom(config, target.password));
  }

  async testConnection(): Promise<ConnectionTestResult> {
    const started = Date.now();
    try {
      await this.#run("RETURN 1 AS ok", {});
      return {
        ok: true,
        latencyMs: Date.now() - started,
        message: "Connected to Neo4j",
      };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: this.#message(error),
      };
    }
  }

  async introspectSchema(): Promise<AdapterSchema> {
    try {
      const [labels, nodes, relationshipTypes, relationships] = await Promise.all([
        this.#run(LABEL_CYPHER, {}),
        this.#run(NODE_CYPHER, {}),
        this.#run(RELATIONSHIP_TYPE_CYPHER, {}),
        this.#run(RELATIONSHIP_CYPHER, {}),
      ]);
      return {
        kind: "neo4j",
        resources: buildSchema({
          labels: cleanNames(strings(labels, "label")),
          nodeRows: nodes.records.map((record) => nodeRow(record)),
          relationshipTypes: strings(relationshipTypes, "relationshipType"),
          relationshipRows: relationships.records.map((record) => relationshipRow(record)),
        }),
      };
    } catch (error) {
      throw this.#publicError(error);
    }
  }

  async query(input: AdapterQuery): Promise<AdapterQueryResult> {
    try {
      if (typeof input.statement === "string") {
        return await this.#queryStatement(input);
      }
      if (input.statement != null) {
        throw new QueryValidationError("Cypher statement must be text");
      }
      const compiled = compileRead(input);
      const result = await this.#run(compiled.text, bindParameters(compiled.parameters));
      const columns = input.columns?.filter((column) => column.length > 0);
      const requested = columns && columns.length > 0 ? columns : undefined;
      const rows = result.records.map((record) => {
        const row = rowFrom(record.get("row"), requested);
        if (compiled.endpoints) {
          addEndpoints(row, record);
        }
        return row;
      });
      const limit = compiled.parameters.limit;
      const columnList = columnsFor(rows, requested);
      if (compiled.endpoints) {
        for (const name of ENDPOINT_COLUMNS) {
          if (!columnList.some((column) => column.name === name)) {
            columnList.push({ name, type: "unknown", nullable: true });
          }
        }
      }
      return {
        columns: columnList,
        rows,
        rowCount: rows.length,
        truncated: rows.length === limit,
      };
    } catch (error) {
      throw this.#publicError(error);
    }
  }

  async close(): Promise<void> {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    await this.#driver.close();
  }

  async #queryStatement(input: AdapterQuery): Promise<AdapterQueryResult> {
    const text = input.statement;
    if (typeof text !== "string") {
      throw new QueryValidationError("Cypher statement must be text");
    }
    if ((input.filters?.length ?? 0) > 0 || (input.orderBy?.length ?? 0) > 0 || (input.offset ?? 0) !== 0) {
      throw new QueryValidationError("Put filters, order, and offset in the Cypher statement");
    }
    const limit = cypherRowLimit(input.limit);
    const parameters = normalizeCypherParameters(input.parameters);
    assertReadOnlyCypher(text);
    const bound = bindStatementParameters(parameters);
    const session = this.#driver.session({
      database: this.#database,
      defaultAccessMode: neo4j.session.READ,
      fetchSize: limit + 1,
    });
    try {
      return await session.executeRead(async (tx) => {
        const explained = tx.run(`EXPLAIN\n${text}`, bound);
        const summary = await explained.summary();
        assertReadPlan(summary.plan);
        const result = tx.run(text, bound);
        const records: CypherRecord[] = [];
        let truncated = false;
        for await (const record of result) {
          if (records.length === limit) {
            truncated = true;
            break;
          }
          records.push(record);
        }
        const rows = records.map((record) => rowFromKeys(record));
        return {
          columns: columnsFor(rows, undefined),
          rows,
          rowCount: rows.length,
          truncated,
        };
      }, { timeout: CYPHER_QUERY_TIMEOUT_MS });
    } finally {
      await session.close();
    }
  }

  async #run(text: string, parameters: ParameterMap): Promise<CypherResult> {
    const session = this.#driver.session({
      database: this.#database,
      defaultAccessMode: neo4j.session.READ,
    });
    try {
      return await session.run(text, parameters);
    } finally {
      await session.close();
    }
  }

  #message(error: unknown): string {
    const text = error instanceof Error ? error.message : "Connection failed";
    return scrubSecrets(text.length > 0 ? text : "Connection failed", this.#secrets);
  }

  #publicError(error: unknown): Error {
    if (error instanceof QueryValidationError) {
      return error;
    }
    return new Error(this.#message(error));
  }
}

export function createNeo4jAdapter(config: Neo4jConnectionConfig): Neo4jAdapter {
  return Neo4jAdapter.fromConfig(config);
}

export { neo4jPublicSummary, resolveNeo4jTarget };
