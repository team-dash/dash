import { QueryValidationError } from "@dash/core";

/** The most characters in one Cypher statement. */
export const MAX_CYPHER_STATEMENT_LENGTH = 20_000;

/** The default row cap. This matches the default limit in `@dash/core`. */
export const DEFAULT_CYPHER_LIMIT = 1_000;

/** The most rows one Cypher statement can return. This matches `@dash/core`. */
export const MAX_CYPHER_LIMIT = 10_000;

/** The read transaction stops after this many milliseconds. */
export const CYPHER_QUERY_TIMEOUT_MS = 60_000;

/**
 * Procedures a read-only statement may call.
 * Any other `CALL` name is rejected.
 */
export const READ_CYPHER_PROCEDURES = [
  "db.labels",
  "db.relationshipTypes",
  "db.propertyKeys",
  "db.schema.visualization",
  "db.schema.nodeTypeProperties",
  "db.schema.relTypeProperties",
] as const;

const READ_PROCEDURES = new Set(READ_CYPHER_PROCEDURES.map((name) => name.toLowerCase()));

const MAX_PARAMETERS = 32;
const MAX_PARAMETER_TEXT = 10_000;
const MAX_PARAMETER_LIST = 100;
const PARAMETER_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const BANNED_NAMES = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Clause keywords that write data or run an admin command.
 * A word after `.` is a property name, so it is not in this set.
 */
const DENY_WORDS = new Set([
  "allocate",
  "alter",
  "create",
  "deallocate",
  "delete",
  "deny",
  "detach",
  "disable",
  "drop",
  "enable",
  "explain",
  "foreach",
  "grant",
  "load",
  "merge",
  "profile",
  "reallocate",
  "remove",
  "rename",
  "revoke",
  "set",
  "show",
  "start",
  "stop",
  "terminate",
  "use",
]);

const WRITE_OPERATOR_PREFIXES = [
  "Administration",
  "Create",
  "Delete",
  "DetachDelete",
  "Drop",
  "Foreach",
  "LoadCSV",
  "Merge",
  "Remove",
  "Set",
  "System",
  "Transaction",
];

interface WordToken {
  kind: "word";
  text: string;
  lower: string;
  quoted: boolean;
}

interface PunctToken {
  kind: "punct";
  text: string;
}

interface ParamToken {
  kind: "param";
  text: string;
}

type Token = WordToken | PunctToken | ParamToken;

export interface CypherPlanNode {
  operatorType: string;
  children?: readonly CypherPlanNode[];
}

/**
 * Reject a Cypher statement that writes data or runs an admin command.
 * A keyword inside a string, a comment, or a backticked name is not a clause.
 */
export function assertReadOnlyCypher(text: string): void {
  if (text.length > MAX_CYPHER_STATEMENT_LENGTH) {
    throw new QueryValidationError("Cypher statement is too long");
  }
  const tokens = tokenize(text);
  if (tokens.length === 0) {
    throw new QueryValidationError("Cypher statement is empty");
  }
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token) {
      continue;
    }
    if (token.kind === "punct" && token.text === ";") {
      throw new QueryValidationError("Cypher statement must be one query");
    }
    if (token.kind === "word" && !token.quoted && DENY_WORDS.has(token.lower)) {
      const previous = tokens[index - 1];
      if (!(previous?.kind === "punct" && previous.text === ".")) {
        throw new QueryValidationError(`Cypher statement contains a write or an admin clause: ${token.lower}`);
      }
    }
    if (token.kind === "word" && token.lower === "in") {
      const previous = tokens[index - 1];
      const next = tokens[index + 1];
      if (
        previous?.kind === "punct" &&
        previous.text === "}" &&
        next?.kind === "word" &&
        next.lower === "transactions"
      ) {
        throw new QueryValidationError("Cypher statement contains IN TRANSACTIONS");
      }
    }
    if (token.kind === "word" && token.lower === "call" && !token.quoted) {
      assertCall(tokens, index);
    }
  }
}

/** Reject a plan that contains a write operator. `EXPLAIN` supplies the plan. */
export function assertReadPlan(plan: CypherPlanNode | false | null | undefined): void {
  if (!plan || typeof plan.operatorType !== "string" || plan.operatorType.length === 0) {
    throw new QueryValidationError("Cypher plan is missing");
  }
  walkPlan(plan, 0);
}

/** Apply the row cap. An omitted limit uses the default. */
export function cypherRowLimit(limit: number | undefined): number {
  const value = limit ?? DEFAULT_CYPHER_LIMIT;
  if (!Number.isInteger(value) || value < 1 || value > MAX_CYPHER_LIMIT) {
    throw new QueryValidationError(`limit must be an integer between 1 and ${MAX_CYPHER_LIMIT}`);
  }
  return value;
}

/** Check parameter names and values. The result is a plain object. */
export function normalizeCypherParameters(value: unknown): Record<string, unknown> {
  if (value === undefined) {
    return {};
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new QueryValidationError("Cypher parameters must be an object");
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length > MAX_PARAMETERS) {
    throw new QueryValidationError(`A Cypher statement accepts at most ${MAX_PARAMETERS} parameters`);
  }
  const output: Record<string, unknown> = {};
  for (const key of keys) {
    if (!PARAMETER_NAME.test(key) || BANNED_NAMES.has(key)) {
      throw new QueryValidationError(`Invalid Cypher parameter: ${key}`);
    }
    Object.defineProperty(output, key, {
      value: parameterValue(record[key], 0),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return output;
}

function parameterValue(value: unknown, depth: number): unknown {
  if (value === null || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    if (value.length > MAX_PARAMETER_TEXT) {
      throw new QueryValidationError("Cypher parameter text is too long");
    }
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new QueryValidationError("Cypher parameter must be a finite number");
    }
    return value;
  }
  if (Array.isArray(value)) {
    if (depth > 0) {
      throw new QueryValidationError("A Cypher parameter list cannot contain a list");
    }
    if (value.length > MAX_PARAMETER_LIST) {
      throw new QueryValidationError("Cypher parameter list is too long");
    }
    return value.map((entry) => parameterValue(entry, depth + 1));
  }
  throw new QueryValidationError("Cypher parameter must be a string, number, boolean, null, or a list");
}

function assertCall(tokens: readonly Token[], index: number): void {
  const next = tokens[index + 1];
  if (!next || (next.kind === "punct" && (next.text === "{" || next.text === "("))) {
    return;
  }
  if (next.kind !== "word") {
    throw new QueryValidationError("Cypher CALL target is not allowed");
  }
  if (next.lower.includes(".")) {
    assertProcedure(next.lower);
    return;
  }
  const parts = [next.lower];
  let cursor = index + 2;
  while (tokens[cursor]?.kind === "punct" && tokens[cursor]?.text === ".") {
    const part = tokens[cursor + 1];
    if (!part || part.kind !== "word") {
      throw new QueryValidationError("Cypher CALL target is not allowed");
    }
    parts.push(part.lower);
    cursor += 2;
  }
  assertProcedure(parts.join("."));
}

function assertProcedure(name: string): void {
  if (!READ_PROCEDURES.has(name)) {
    throw new QueryValidationError(`Cypher procedure is not allowed: ${name}`);
  }
}

function walkPlan(node: CypherPlanNode, depth: number): void {
  if (depth > 200) {
    throw new QueryValidationError("Cypher plan is too deep");
  }
  if (typeof node.operatorType !== "string" || node.operatorType.length === 0) {
    throw new QueryValidationError("Cypher plan is missing");
  }
  if (WRITE_OPERATOR_PREFIXES.some((prefix) => node.operatorType.startsWith(prefix))) {
    throw new QueryValidationError(`Cypher plan contains a write operator: ${node.operatorType}`);
  }
  for (const child of node.children ?? []) {
    walkPlan(child, depth + 1);
  }
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < input.length) {
    const char = input[index];
    if (char === undefined) {
      break;
    }
    if (char === " " || char === "\t" || char === "\n" || char === "\r" || char === "\f" || char === "\v") {
      index += 1;
      continue;
    }
    const code = char.charCodeAt(0);
    if (code < 32 || code === 127) {
      throw new QueryValidationError("Cypher statement contains a control character");
    }
    if (char === "/" && input[index + 1] === "/") {
      index += 2;
      while (index < input.length && input[index] !== "\n") {
        index += 1;
      }
      continue;
    }
    if (char === "/" && input[index + 1] === "*") {
      const end = input.indexOf("*/", index + 2);
      if (end < 0) {
        throw new QueryValidationError("Cypher comment is not closed");
      }
      index = end + 2;
      continue;
    }
    if (char === "'" || char === '"') {
      index = skipString(input, index, char);
      continue;
    }
    if (char === "`") {
      const ident = readBacktick(input, index);
      tokens.push({ kind: "word", text: ident.text, lower: ident.text.toLowerCase(), quoted: true });
      index = ident.next;
      continue;
    }
    if (char === "$") {
      const parameter = readParameter(input, index);
      tokens.push({ kind: "param", text: parameter.text });
      index = parameter.next;
      continue;
    }
    if (char >= "0" && char <= "9") {
      index += 1;
      while (index < input.length && /[0-9.]/.test(input[index] ?? "")) {
        index += 1;
      }
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      const start = index;
      index += 1;
      while (index < input.length && /[A-Za-z0-9_]/.test(input[index] ?? "")) {
        index += 1;
      }
      const text = input.slice(start, index);
      tokens.push({ kind: "word", text, lower: text.toLowerCase(), quoted: false });
      continue;
    }
    if (code > 127) {
      throw new QueryValidationError("Cypher statement contains a character that is not ASCII");
    }
    tokens.push({ kind: "punct", text: char });
    index += 1;
  }
  return tokens;
}

function skipString(input: string, start: number, quote: string): number {
  let index = start + 1;
  while (index < input.length) {
    const char = input[index];
    if (char === undefined) {
      break;
    }
    if (char === "\\") {
      if (index + 1 >= input.length) {
        throw new QueryValidationError("Cypher string is not closed");
      }
      index += 2;
      continue;
    }
    if (char === "\n" || char === "\r") {
      throw new QueryValidationError("Cypher string cannot span lines");
    }
    if (char === quote) {
      if (input[index + 1] === quote) {
        index += 2;
        continue;
      }
      return index + 1;
    }
    index += 1;
  }
  throw new QueryValidationError("Cypher string is not closed");
}

function readBacktick(input: string, start: number): { text: string; next: number } {
  let index = start + 1;
  let text = "";
  while (index < input.length) {
    const char = input[index];
    if (char === undefined) {
      break;
    }
    if (char === "`") {
      if (input[index + 1] === "`") {
        text += "`";
        index += 2;
        continue;
      }
      return { text, next: index + 1 };
    }
    if (char === "\n" || char === "\r") {
      throw new QueryValidationError("Cypher identifier is not closed");
    }
    text += char;
    index += 1;
  }
  throw new QueryValidationError("Cypher identifier is not closed");
}

function readParameter(input: string, start: number): { text: string; next: number } {
  let index = start + 1;
  if (input[index] === "`") {
    const ident = readBacktick(input, index);
    if (ident.text.length === 0) {
      throw new QueryValidationError("Cypher parameter name is missing");
    }
    return ident;
  }
  const nameStart = index;
  while (index < input.length && /[A-Za-z0-9_]/.test(input[index] ?? "")) {
    index += 1;
  }
  if (index === nameStart) {
    throw new QueryValidationError("Cypher parameter name is missing");
  }
  return { text: input.slice(nameStart, index), next: index };
}
