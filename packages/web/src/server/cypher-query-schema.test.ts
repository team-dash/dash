import { describe, expect, it } from "vitest";
import { dataSourceQuerySchema } from "../routes/api/data-sources.$id.query.ts";
import { widgetSchema } from "./widget-schema.ts";

const statement = "MATCH (n:orders) WHERE n.status = $status RETURN n.id AS id";

describe("Cypher query storage", () => {
  it("keeps a Cypher statement on a widget and on a query request", () => {
    const widget = widgetSchema.parse({
      id: "open-orders",
      type: "chart",
      title: "Open orders",
      layout: { x: 0, y: 0, w: 6, h: 4 },
      dataSourceId: "neo4j-demo",
      query: { statement, parameters: { status: "open" }, limit: 100 },
      chart: { type: "bar", encode: { x: "id", y: "id" } },
    });
    expect(widget).toMatchObject({
      dataSourceId: "neo4j-demo",
      query: { resource: "cypher", statement, parameters: { status: "open" }, limit: 100 },
    });
    expect(widget).not.toHaveProperty("snapshot");

    expect(dataSourceQuerySchema.parse({ statement, parameters: { status: "open" }, limit: 20 })).toEqual({
      resource: "cypher",
      statement,
      parameters: { status: "open" },
      limit: 20,
    });
    expect(dataSourceQuerySchema.parse({ resource: "node.orders", limit: 5 })).toEqual({
      resource: "node.orders",
      limit: 5,
    });
  });
});
