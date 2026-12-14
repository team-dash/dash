import type { ConnectionConfig } from "@dash/core";
import { openBigQueryExporter } from "./bigquery.ts";
import { openCassandraExporter } from "./cassandra.ts";
import { openClickHouseExporter } from "./clickhouse.ts";
import { openCouchbaseExporter } from "./couchbase.ts";
import { openDatabricksExporter } from "./databricks.ts";
import { openDynamoDbExporter } from "./dynamodb.ts";
import { openElasticsearchExporter } from "./elasticsearch.ts";
import { ExportUnsupportedError } from "./errors.ts";
import type { DatasetExporter } from "./job.ts";
import { openDocumentDbExporter, openMongoExporter } from "./mongo.ts";
import { openNeo4jExporter } from "./neo4j.ts";
import { openOpenSearchExporter } from "./opensearch.ts";
import { openSnowflakeExporter } from "./snowflake.ts";
import { openSqlExporter } from "./sql-open.ts";
import { exportSupport } from "./support.ts";

/** Open an exporter for a saved connection. Close it after the export. */
export function createDatasetExporter(config: ConnectionConfig): DatasetExporter {
  if (config.kind === "bigquery") {
    return openBigQueryExporter(config);
  }
  if (config.kind === "snowflake") {
    return openSnowflakeExporter(config);
  }
  if (config.kind === "mongodb") {
    return openMongoExporter(config);
  }
  if (config.kind === "documentdb") {
    return openDocumentDbExporter(config);
  }
  if (config.kind === "neo4j") {
    return openNeo4jExporter(config);
  }
  if (config.kind === "databricks") {
    return openDatabricksExporter(config);
  }
  if (config.kind === "dynamodb") {
    return openDynamoDbExporter(config);
  }
  if (config.kind === "elasticsearch") {
    return openElasticsearchExporter(config);
  }
  if (config.kind === "opensearch") {
    return openOpenSearchExporter(config);
  }
  if (config.kind === "couchbase") {
    return openCouchbaseExporter(config);
  }
  if (config.kind === "clickhouse") {
    return openClickHouseExporter(config);
  }
  if (config.kind === "cassandra") {
    return openCassandraExporter(config);
  }
  const sql = openSqlExporter(config);
  if (sql) {
    return sql;
  }
  const support = exportSupport(config.kind);
  throw new ExportUnsupportedError(
    config.kind,
    support.reason || "Export is not available for this provider.",
  );
}
