import { AsyncLocalStorage } from "node:async_hooks";
import type { OrganizationLimits } from "@dash/core";

/** One organization, as the registry records it. The server chooses each value. */
export interface OrganizationRef {
  id: string;
  name: string;
  settingsDatabase: string;
  dataDatabase: string;
  /** Private networks that an operator opened for the data sources of this organization, in CIDR notation. */
  privateRanges?: readonly string[];
  /** Limits that an operator changed. */
  limits?: Partial<OrganizationLimits>;
}

/** The answer for a request that names no usable organization. The guard sends it. */
export interface OrganizationRefusal {
  status: number;
  message: string;
  code: string;
}

interface TenantStore {
  organization?: OrganizationRef;
  refusal?: OrganizationRefusal;
}

const STORE = Symbol.for("dash.tenancy.context");

/**
 * The context store is on `globalThis`. Nitro bundles its plugins apart from
 * the routes, so a module variable exists two times in the built server. A
 * scheduled job must see the same context as a request.
 */
function storage(): AsyncLocalStorage<TenantStore> {
  const store = globalThis as typeof globalThis & { [STORE]?: AsyncLocalStorage<TenantStore> };
  store[STORE] ??= new AsyncLocalStorage<TenantStore>();
  return store[STORE];
}

/** The error for app state access with no organization. There is no default organization. */
export class OrganizationContextError extends Error {
  constructor() {
    super("This operation has no organization context");
    this.name = "OrganizationContextError";
  }
}

/** Run a function for one organization. A request and a scheduled job use this same function. */
export function runInOrganization<T>(organization: OrganizationRef, fn: () => T): T {
  return storage().run({ organization }, fn);
}

/** Run a request handler that has no organization. App state access then throws. */
export function runWithRefusal<T>(refusal: OrganizationRefusal, fn: () => T): T {
  return storage().run({ refusal }, fn);
}

export function organizationRefusal(): OrganizationRefusal | undefined {
  return storage().getStore()?.refusal;
}

/** A key for a map that all organizations share. An id such as a workspace id is unique only in one organization. */
export function organizationKey(value = ""): string {
  return `${currentOrganization()?.id ?? ""}\0${value}`;
}

export function currentOrganization(): OrganizationRef | undefined {
  return storage().getStore()?.organization;
}

export function requireOrganization(): OrganizationRef {
  const organization = currentOrganization();
  if (!organization) {
    throw new OrganizationContextError();
  }
  return organization;
}
