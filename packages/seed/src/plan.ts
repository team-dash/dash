import { createHash } from "node:crypto";
import type { DataSourceKind } from "@dash/core";
import type { SeedSize } from "./model/types.ts";
import { DOMAIN_KEYS, type SeedDomainKey } from "./table.ts";

/** Kinds that have a seed writer in this version. */
export const SEEDABLE_KINDS = ["postgres", "mongodb", "bigquery", "neo4j", "oracle", "mysql", "snowflake"] as const;
export type SeedableKind = (typeof SEEDABLE_KINDS)[number];

export function isSeedableKind(kind: string): kind is SeedableKind {
  return (SEEDABLE_KINDS as readonly string[]).includes(kind);
}

export const DOMAIN_LABELS: Record<SeedDomainKey, string> = {
  app: "Product database",
  billing: "Billing",
  crm: "Sales CRM",
  finance: "Finance warehouse",
  product: "Product analytics",
  marketing: "Marketing analytics",
  support: "Customer support",
};

/**
 * Where each domain would live in a real company, best first. Kinds without
 * a writer yet are in the lists, so a new writer needs no change here.
 */
export const DOMAIN_PREFERENCES: Record<SeedDomainKey, readonly DataSourceKind[]> = {
  app: ["postgres", "mysql", "oracle", "bigquery", "mongodb", "neo4j"],
  billing: ["stripe", "postgres", "mysql", "oracle", "bigquery", "mongodb", "neo4j"],
  crm: ["mysql", "postgres", "oracle", "bigquery", "mongodb", "neo4j"],
  finance: ["redshift", "snowflake", "bigquery", "postgres", "mysql", "oracle", "mongodb", "neo4j"],
  product: ["bigquery", "databricks", "postgres", "mysql", "oracle", "mongodb", "neo4j"],
  marketing: ["bigquery", "postgres", "mysql", "oracle", "mongodb", "neo4j"],
  support: ["mongodb", "postgres", "mysql", "oracle", "bigquery", "neo4j"],
};

/** The SQL schema or dataset of a domain. */
export function sqlNamespace(domain: SeedDomainKey): string {
  return `fernway_${domain}`;
}

/** The resource name that Dash queries for a domain table. */
export function resourceName(kind: SeedableKind, domain: SeedDomainKey, table: string): string {
  if (kind === "mongodb") return `${domain}_${table}`;
  if (kind === "neo4j") return `node.${domain}_${table}`;
  if (kind === "oracle") return `${sqlNamespace(domain)}_${table}`;
  if (kind === "mysql") return `${sqlNamespace(domain)}.${table}`;
  if (kind === "snowflake") return `${sqlNamespace(domain)}.${table}`;
  return `${sqlNamespace(domain)}.${table}`;
}

/** A short label for where a domain lands in a source. */
export function namespaceLabel(kind: SeedableKind, domain: SeedDomainKey): string {
  if (kind === "mongodb") return `${domain}_* collections`;
  if (kind === "neo4j") return `${domain}_* nodes`;
  if (kind === "oracle") return `${sqlNamespace(domain)}_* tables`;
  if (kind === "mysql") return sqlNamespace(domain);
  if (kind === "snowflake") return sqlNamespace(domain);
  return sqlNamespace(domain);
}

export interface PlanSource {
  id: string;
  name: string;
  kind: DataSourceKind;
  createdAt: string;
  updatedAt: string;
  /** A reason to refuse this source, for example that it is the Dash app database. */
  refusal?: string;
}

export interface PlanAssignment {
  domain: SeedDomainKey;
  label: string;
  sourceId: string;
  sourceName: string;
  kind: SeedableKind;
  namespace: string;
}

export type PlanSourceStatus = "target" | "unused" | "unsupported" | "refused";

export interface PlanSourceSummary {
  id: string;
  name: string;
  kind: DataSourceKind;
  status: PlanSourceStatus;
  reason: string | null;
  domains: SeedDomainKey[];
}

export interface SeedPlan {
  planId: string;
  size: SeedSize;
  assignments: PlanAssignment[];
  sources: PlanSourceSummary[];
}

function assignment(source: PlanSource, domain: SeedDomainKey): PlanAssignment | null {
  if (!isSeedableKind(source.kind)) return null;
  return {
    domain,
    label: DOMAIN_LABELS[domain],
    sourceId: source.id,
    sourceName: source.name,
    kind: source.kind,
    namespace: namespaceLabel(source.kind, domain),
  };
}

/**
 * Returns the domain where this kind has the lowest preference index.
 * The kind qualifies for a domain only when that list contains the kind.
 * A tie keeps the earlier domain in DOMAIN_KEYS.
 */
function bestFitDomain(kind: DataSourceKind): SeedDomainKey | null {
  let bestDomain: SeedDomainKey | null = null;
  let bestIndex = -1;
  for (const domain of DOMAIN_KEYS) {
    const index = DOMAIN_PREFERENCES[domain].indexOf(kind);
    if (index < 0) continue;
    if (bestDomain !== null && index >= bestIndex) continue;
    bestDomain = domain;
    bestIndex = index;
  }
  return bestDomain;
}

/** The plan shows this text when a source receives only its best-fit domain. */
const BEST_FIT_REASON = "This is the best fit for this kind.";

/**
 * This function picks target sources for each domain.
 * With no source id, each domain goes to every usable source of the first kind on its list.
 * Older sources come first.
 * A seedable source whose kind wins no domain receives one domain.
 * That domain is the best fit for the kind. The kind has the lowest index on that list.
 *
 * A tie uses the order of DOMAIN_KEYS. Every source of that kind receives the same domain.
 * These extra assignments follow the preferred assignments. The first source for one database owns the rows.
 * With a source id, every domain uses that source when it is seedable.
 */
export function planSeed(sources: PlanSource[], size: SeedSize, sourceId?: string): SeedPlan {
  const ordered = [...sources].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const forced = sourceId?.trim() || undefined;
  const chosen = forced ? ordered.find((source) => source.id === forced) : undefined;
  const usable = ordered.filter((source) => !source.refusal && isSeedableKind(source.kind));
  const assignments: PlanAssignment[] = [];
  const bestFitIds = new Set<string>();
  if (forced) {
    if (chosen && !chosen.refusal) {
      for (const domain of DOMAIN_KEYS) {
        const item = assignment(chosen, domain);
        if (item) assignments.push(item);
      }
    }
  } else {
    for (const domain of DOMAIN_KEYS) {
      for (const kind of DOMAIN_PREFERENCES[domain]) {
        const matches = usable.filter((item) => item.kind === kind);
        if (matches.length === 0) continue;
        for (const source of matches) {
          const item = assignment(source, domain);
          if (item) assignments.push(item);
        }
        break;
      }
    }
    const assigned = new Set(assignments.map((item) => item.sourceId));
    const fitByKind = new Map<DataSourceKind, SeedDomainKey | null>();
    for (const source of usable) {
      if (assigned.has(source.id)) continue;
      let fit = fitByKind.get(source.kind);
      if (fit === undefined) {
        fit = bestFitDomain(source.kind);
        fitByKind.set(source.kind, fit);
      }
      if (fit === null) continue;
      const item = assignment(source, fit);
      if (!item) continue;
      assignments.push(item);
      bestFitIds.add(source.id);
    }
  }
  const summaries: PlanSourceSummary[] = ordered.map((source) => {
    const domains = assignments.filter((item) => item.sourceId === source.id).map((item) => item.domain);
    if (source.refusal) return { id: source.id, name: source.name, kind: source.kind, status: "refused", reason: source.refusal, domains };
    if (!isSeedableKind(source.kind)) {
      return { id: source.id, name: source.name, kind: source.kind, status: "unsupported", reason: "No seed writer for this kind yet.", domains };
    }
    if (domains.length === 0) {
      const forcedOk = Boolean(chosen && !chosen.refusal && isSeedableKind(chosen.kind));
      const reason = forcedOk
        ? "The selected source receives every domain."
        : "A preferred kind receives the domains.";
      return { id: source.id, name: source.name, kind: source.kind, status: "unused", reason, domains };
    }
    return {
      id: source.id,
      name: source.name,
      kind: source.kind,
      status: "target",
      reason: bestFitIds.has(source.id) ? BEST_FIT_REASON : null,
      domains,
    };
  });
  const fingerprint = JSON.stringify({
    size,
    sourceId: forced ?? null,
    assignments: assignments.map((item) => [item.domain, item.sourceId, item.kind]),
    versions: ordered.filter((source) => assignments.some((item) => item.sourceId === source.id)).map((source) => [source.id, source.updatedAt]),
  });
  return {
    planId: createHash("sha256").update(fingerprint).digest("hex").slice(0, 32),
    size,
    assignments,
    sources: summaries,
  };
}
