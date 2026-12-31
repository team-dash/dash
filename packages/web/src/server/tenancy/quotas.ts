import type { OrganizationLimits } from "@dash/core";
import { datasetRows, dataSources, refreshJobsV2 } from "../db.ts";
import { requireOrganization } from "./context.ts";

export const DEFAULT_LIMITS: OrganizationLimits = { queries: 16, jobs: 500, sources: 100, rows: 5_000_000 };

/** Rows in one stored group. `DATASET_CHUNK_ROWS` in `services/datasets.ts` has the same value. */
const GROUP_ROWS = 200;
const WAITING_QUERIES = 200;
/** A server that never answers must not keep a slot. */
const QUERY_LIMIT_MS = 5 * 60_000;

export class OrganizationLimitError extends Error {
  constructor(what: string) {
    super(`This organization reached its limit for ${what}. Ask the operator of this server for more.`);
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

/** Count groups and not rows. The count reads only an index. */
export async function assertRowsFit(rows: number): Promise<void> {
  if ((await (await datasetRows()).countDocuments()) * GROUP_ROWS + rows > limitOf("rows")) {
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
