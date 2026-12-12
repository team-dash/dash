# Neo4j adapter

`@dash/adapter-neo4j` implements `DataAdapter` for Neo4j.

A structured query reads one node label or one relationship type. The resource is `node.<label>` or `relationship.<type>`. The adapter sends Cypher with bound parameters. The query text does not contain a label, a type, a property name, or a literal from the request.

A relationship row keeps the relationship properties. It also includes these fields:

- `startElementId` is the element id of the start node.
- `startLabels` is the label list of that node.
- `endElementId` is the element id of the end node.
- `endLabels` is the label list of that node.

A property with one of those names is replaced by the endpoint value.

Use `statement` when the question needs more than one label or relationship type. `query_data` accepts `statement` and `parameters`. A live chart stores the same statement and runs it again. Give `dataSourceId` and `statement` to `add_chart_widget`. Set `resource` to `cypher` when you store the query yourself. The adapter ignores `resource` when `statement` is set.

Put filters, sort order, and `SKIP` in the statement. Do not set `filters`, `orderBy`, or `offset` on that query.

The adapter rejects a write and an admin command:

1. Check the statement before a session opens. A keyword inside a string, a comment, or a name in backticks is not a clause.
2. Run the statement with `executeRead` in read mode.
3. Run `EXPLAIN` and reject a plan that contains a write operator.

`CALL` can use only these procedures:

- `db.labels`
- `db.relationshipTypes`
- `db.propertyKeys`
- `db.schema.visualization`
- `db.schema.nodeTypeProperties`
- `db.schema.relTypeProperties`

The adapter returns at most 10000 rows. The default limit is 1000. `truncated` is true when another row exists. The read transaction stops after 60 seconds. A statement can have 20000 characters and 32 parameters. A parameter is a string, a number, a boolean, null, or a list of those values.

This statement returns the open-order value for each component and each supplier:

```cypher
MATCH (s:commerce_supplier)-[:SUPPLIES]->(comp:commerce_component)-[:USED_IN]->(p:commerce_product)
MATCH (o:commerce_order {status: 'open'})-[:HAS_LINE]->(line:commerce_line)-[:FOR_PRODUCT]->(p)
WITH s.name AS supplier, comp.name AS component, sum(line.amount_usd) AS open_order_value
RETURN supplier, component, open_order_value
ORDER BY supplier ASC, component ASC
```

`bolt+ssc://` and `neo4j+ssc://` are rejected. Those schemes do not check the server certificate.

The local cluster is the `neo4j` service in `docker-compose.test.yml`. It listens at `bolt://neo4j:dash@127.0.0.1:17687`. The database name is `neo4j`. The user name is `neo4j`.

```bash
pnpm test:services:start
pnpm --filter @dash/adapter-neo4j test
```
