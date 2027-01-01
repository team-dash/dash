import { randomBytes } from "node:crypto";

const ORGANIZATION_ID = /^[0-9a-f]{16}$/;

export function isOrganizationId(value: string): boolean {
  return ORGANIZATION_ID.test(value);
}

export function newOrganizationId(): string {
  return randomBytes(8).toString("hex");
}
