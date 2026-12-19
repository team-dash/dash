import {
  QueryValidationError,
  type AdapterQuery,
  type AdapterQueryResult,
  type AdapterSchema,
  type ConnectionConfig,
  type ConnectionTestResult,
  type DataAdapter,
} from "@dash/core";
import { getAdapter, testAdapter } from "../adapters/registry.ts";
import { getDataSourceConfig, type DataSourceAccess } from "./data-sources.ts";

function failedTest(cause: unknown): ConnectionTestResult {
  return {
    ok: false,
    latencyMs: 0,
    message: cause instanceof Error ? cause.message : "Connection failed",
  };
}

async function openAndTest(config: ConnectionConfig): Promise<ConnectionTestResult> {
  let adapter: DataAdapter;
  try {
    adapter = await testAdapter(config);
  } catch (cause) {
    return failedTest(cause);
  }
  try {
    return await adapter.testConnection();
  } finally {
    await adapter.close();
  }
}

export async function queryDataSource(
  access: DataSourceAccess,
  dataSourceId: string,
  query: AdapterQuery,
): Promise<AdapterQueryResult> {
  const config = await getDataSourceConfig(access, dataSourceId);
  if (!config) {
    throw new Error("Data source not found");
  }
  if (query.statement != null && config.kind !== "neo4j") {
    throw new QueryValidationError("Only a Neo4j data source accepts a Cypher statement");
  }
  const adapter = getAdapter(access.workspaceId, dataSourceId, config);
  return adapter.query(query);
}

export async function schemaForDataSource(
  access: DataSourceAccess,
  dataSourceId: string,
): Promise<AdapterSchema> {
  const config = await getDataSourceConfig(access, dataSourceId);
  if (!config) {
    throw new Error("Data source not found");
  }
  const adapter = getAdapter(access.workspaceId, dataSourceId, config);
  return adapter.introspectSchema();
}

export async function testDataSourceConnection(access: DataSourceAccess, dataSourceId: string) {
  const config = await getDataSourceConfig(access, dataSourceId);
  if (!config) {
    throw new Error("Data source not found");
  }
  return openAndTest(config);
}

export async function testConnectionConfig(config: ConnectionConfig) {
  return openAndTest(config);
}
