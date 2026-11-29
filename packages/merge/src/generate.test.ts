import { describe, expect, it } from "vitest";
import { MergeSpecError } from "./errors.ts";
import { MERGE_DRAFT_JSON_SCHEMA, generateMergeSpec, type LlmClient, type LlmRequest } from "./generate.ts";
import { MAX_MERGE_PROMPT_CHARS, type MergeSchemaPair } from "./spec.ts";

const sourceA = { dataSourceId: "src_a", resource: "public.customers" };
const sourceB = { dataSourceId: "src_b", resource: "accounts" };

function schemas(): MergeSchemaPair {
  return {
    a: {
      kind: "postgres",
      resources: [
        {
          name: "customers",
          namespace: "public",
          kind: "table",
          columns: [
            { name: "id", type: "integer", nullable: false },
            { name: "email", type: "text", nullable: false },
          ],
        },
      ],
    },
    b: {
      kind: "mongodb",
      resources: [
        {
          name: "accounts",
          kind: "collection",
          columns: [
            { name: "customer_id", type: "string", nullable: false },
            { name: "email", type: "string", nullable: false },
          ],
        },
      ],
    },
  };
}

const draft = {
  joinType: "inner",
  keys: [{ left: "id", right: "customer_id" }],
  columns: [
    { output: "customer_id", source: "a", column: "id" },
    { output: "customer_email", source: "a", column: "email" },
    { output: "account_email", source: "b", column: "email" },
  ],
  keyCoercion: "string",
};

function client(text: string): LlmClient & { requests: LlmRequest[] } {
  const requests: LlmRequest[] = [];
  return {
    requests,
    async complete(request) {
      requests.push(request);
      return { text };
    },
  };
}

async function specError(text: string): Promise<MergeSpecError> {
  try {
    await generateMergeSpec({
      prompt: "Merge customers and accounts on the customer id.",
      sourceA,
      sourceB,
      schemaA: schemas().a,
      schemaB: schemas().b,
      llm: client(text),
    });
  } catch (error) {
    if (error instanceof MergeSpecError) return error;
    throw error;
  }
  throw new Error("expected a merge spec error");
}

describe("generateMergeSpec", () => {
  it("turns a valid model object into a merge spec", async () => {
    const llm = client(JSON.stringify(draft));
    const pair = schemas();
    const spec = await generateMergeSpec({
      prompt: "Merge customers and accounts on the customer id.",
      sourceA,
      sourceB,
      schemaA: pair.a,
      schemaB: pair.b,
      llm,
    });
    expect(spec.joinType).toBe("inner");
    expect(spec.keyCoercion).toBe("string");
    expect(spec.sourceA).toEqual(sourceA);
    expect(spec.outputSchema.map((column) => column.name)).toEqual([
      "customer_id",
      "customer_email",
      "account_email",
    ]);
    expect(llm.requests).toHaveLength(1);
    const request = llm.requests[0]!;
    expect(request.user).toContain("Merge customers and accounts on the customer id.");
    expect(request.user).toContain("public.customers");
    expect(request.user).toContain("customer_id");
    expect(request.system).toContain("keyCoercion");
    expect(request.jsonSchema).toMatchObject({
      type: "object",
      additionalProperties: false,
      required: expect.arrayContaining(["joinType", "keys", "columns"]),
    });
    expect(MERGE_DRAFT_JSON_SCHEMA).toBe(request.jsonSchema);
  });

  it("accepts one JSON object inside a markdown fence", async () => {
    const spec = await generateMergeSpec({
      prompt: "Join on the customer id.",
      sourceA,
      sourceB,
      schemaA: schemas().a,
      schemaB: schemas().b,
      llm: client(`\`\`\`json\n${JSON.stringify(draft)}\n\`\`\``),
    });
    expect(spec.keys).toEqual([{ left: "id", right: "customer_id" }]);
  });

  it("rejects a model object that names an unknown column", async () => {
    const error = await specError(
      JSON.stringify({
        ...draft,
        columns: [{ output: "nickname", source: "a", column: "nickname" }],
      }),
    );
    expect(error.code).toBe("invalid");
    expect(error.message).toMatch(/nickname/);
    expect(error.issues.length).toBeGreaterThan(0);
  });

  it("rejects a model object with a bad join type", async () => {
    const error = await specError(JSON.stringify({ ...draft, joinType: "right" }));
    expect(error.code).toBe("invalid");
    expect(error.message).toMatch(/joinType must be inner, left, or full/);
  });

  it("rejects a strict spec when the key types differ", async () => {
    const { keyCoercion, ...withoutCoercion } = draft;
    void keyCoercion;
    const error = await specError(JSON.stringify(withoutCoercion));
    expect(error.code).toBe("invalid");
    expect(error.message).toMatch(/Join key types differ/);
    expect(error.message).toMatch(/integer/);
    expect(error.message).toMatch(/string/);
  });

  it("rejects malformed model text", async () => {
    const broken = await specError("{");
    expect(broken.code).toBe("malformed");
    expect(broken.message).toMatch(/malformed JSON/);

    const prose = await specError("not json");
    expect(prose.code).toBe("malformed");

    const quoted = await specError(JSON.stringify("{\"joinType\":\"inner\"}"));
    expect(quoted.code).toBe("malformed");
    expect(quoted.message).toMatch(/not an object/);
  });

  it("rejects a reply that can mean more than one spec", async () => {
    const list = await specError(JSON.stringify([draft, draft]));
    expect(list.code).toBe("ambiguous");
    expect(list.message).toMatch(/list/);

    const extra = await specError(`${JSON.stringify({ ...draft, note: "use } brace" })}\nI could also join on email.`);
    expect(extra.code).toBe("ambiguous");
    expect(extra.message).toMatch(/text around the JSON object/);

    const alternatives = await specError(JSON.stringify({ ...draft, alternatives: [draft] }));
    expect(alternatives.code).toBe("ambiguous");
    expect(alternatives.message).toMatch(/more than one merge spec/);
  });

  it("does not call the model for an empty prompt or an unknown resource", async () => {
    const llm = client(JSON.stringify(draft));
    await expect(
      generateMergeSpec({
        prompt: "   ",
        sourceA,
        sourceB,
        schemaA: schemas().a,
        schemaB: schemas().b,
        llm,
      }),
    ).rejects.toThrow(/prompt is empty/);
    await expect(
      generateMergeSpec({
        prompt: "x".repeat(MAX_MERGE_PROMPT_CHARS + 1),
        sourceA,
        sourceB,
        schemaA: schemas().a,
        schemaB: schemas().b,
        llm,
      }),
    ).rejects.toThrow(/8000/);
    await expect(
      generateMergeSpec({
        prompt: "Join the tables.",
        sourceA: { dataSourceId: "src_a", resource: "missing" },
        sourceB,
        schemaA: schemas().a,
        schemaB: schemas().b,
        llm,
      }),
    ).rejects.toThrow(/not in source A/);
    expect(llm.requests).toHaveLength(0);
  });
});
