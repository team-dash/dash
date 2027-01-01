import type { OrganizationLimits } from "@dash/core";
import { dataSources, datasets, refreshJobsV2 } from "../db.ts";
import { requireOrganization } from "./context.ts";

export const DEFAULT_LIMITS: OrganizationLimits = { queries: 16, jobs: 500, sources: 100, rows: 5_000_000 };

const WAITING_QUERIES = 200;
/** A server that never answers must not keep a slot. */
const QUERY_LIMIT_MS = 5 * 60_000;

export class OrganizationLimitError extends Error {
  constructor(what: string) {
    super(`This organization reached its limit for ${what}. Ask a System Admin for more.`);
    this.name = "OrganizationLimitError";
  }
}

/** The limit of the current organization. */
function limitOf(name: keyof OrganizationLimits): number {
  return requireOrganization().limits?.[name] ?? DEFAULT_LIMITS[name];
}

export async function assertSourceFits(): Promise<void> {
  if ((await (await dataSources()).countDocuments()) >= limitOf("sources")) {
    throw new OrganizationLimitError("data sources");
  }
}

export async function jobFits(): Promise<boolean> {
  return (await (await refreshJobsV2()).countDocuments({ status: { $in: ["queued", "leased"] } })) < limitOf("jobs");
}

/**
 * Check the rows of all datasets together with `rows` for one dataset. The
 * earlier snapshots do not count, because Dash keeps only a small number of them.
 */
export async function assertRowsFit(rows: number, datasetId?: string): Promise<void> {
  const [others] = await (await datasets())
    .aggregate<{ rows: number }>([
      { $match: datasetId === undefined ? {} : { _id: { $ne: datasetId } } },
      { $group: { _id: null, rows: { $sum: "$rowCount" } } },
    ])
    .toArray();
  if ((others?.rows ?? 0) + rows > limitOf("rows")) {
    throw new OrganizationLimitError("stored dataset rows");
  }
}

interface QuerySlots {
  active: number;
  waiting: (() => void)[];
}

const SLOTS = Symbol.for("dash.tenancy.querySlots");

/** The slots are on `globalThis`, because the built server has two copies of this module. */
function slots(): Map<string, QuerySlots> {
  const store = globalThis as typeof globalThis & { [SLOTS]?: Map<string, QuerySlots> };
  store[SLOTS] ??= new Map();
  return store[SLOTS];
}

async function withTimeLimit<T>(run: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("The data source did not answer in 5 minutes.")), QUERY_LIMIT_MS);
    timer.unref();
  });
  return Promise.race([run(), late]).finally(() => clearTimeout(timer));
}

/** Run one query of the current organization. It waits while the organization uses all its slots. */
export async function withQuerySlot<T>(run: () => Promise<T>): Promise<T> {
  const { id } = requireOrganization();
  const all = slots();
  const mine = all.get(id) ?? { active: 0, waiting: [] };
  all.set(id, mine);
  if (mine.active < limitOf("queries")) {
    mine.active += 1;
  } else {
    if (mine.waiting.length >= WAITING_QUERIES) throw new OrganizationLimitError("queries at the same time");
    // The query that ends gives its slot to this one.
    await new Promise<void>((resolve) => mine.waiting.push(resolve));
  }
  try {
    return await withTimeLimit(run);
  } finally {
    const next = mine.waiting.shift();
    if (next) next();
    else {
      mine.active -= 1;
      if (mine.active === 0) all.delete(id);
    }
  }
}
