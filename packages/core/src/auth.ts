export const USER_ROLES = ["admin", "member"] as const;
export type UserRole = (typeof USER_ROLES)[number];

/** Display names. `member` is stored for compatibility and shown as "User". */
export const USER_ROLE_LABELS: Record<UserRole, string> = {
  admin: "Admin",
  member: "User",
};

export function isUserRole(value: string): value is UserRole {
  return (USER_ROLES as readonly string[]).includes(value);
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  createdAt: string;
}

/** One organization of the signed-in person. */
export interface AccountOrganization {
  id: string;
  name: string;
  role: UserRole;
}

/** The signed-in person and their organizations. */
export interface AccountOrganizations {
  /** A System Admin manages all organizations at `/system`. */
  account: { id: string; email: string; name: string; systemAdmin: boolean };
  organizations: AccountOrganization[];
  /** The names of the organizations that a System Admin stopped. */
  stopped: string[];
}

/** What one organization can use, so that it cannot take the server from the others. A System Admin can change a limit. */
export interface OrganizationLimits {
  /** Queries to data sources at the same time, in one server process. */
  queries: number;
  /** Refresh jobs that wait or run. */
  jobs: number;
  sources: number;
  /** Rows in all datasets. The earlier snapshots do not count. */
  rows: number;
}

/** An organization as a System Admin sees it. It has no data of the organization. */
export interface SystemOrganization {
  id: string;
  name: string;
  status: "provisioning" | "active" | "suspended" | "deleting" | "deleted";
  createdAt: string;
  /** True when no person can manage this organization. */
  needsAdmin: boolean;
  /** True when the System Admin who reads the list is a member. */
  member: boolean;
  /** Private networks that its data sources can use, in CIDR notation. */
  privateRanges: string[];
  limits: OrganizationLimits;
  /** Set while the status is `deleting`. Dash then removes the data. */
  deleteAfter: string | null;
}

/** A change that can give a System Admin access to the data of an organization. Its admins see each one. */
export interface SystemAccessEntry {
  id: string;
  at: string;
  /** The email of the System Admin. */
  by: string;
  action: "join_organization" | "leave_organization" | "invite_admin";
}

/** A pending invitation as administrators see it. The link token is never listed. */
export interface PublicInvitation {
  id: string;
  email: string;
  role: UserRole;
  invitedBy: { id: string; name: string } | null;
  createdAt: string;
  expiresAt: string;
  status: "pending" | "expired";
}

/** What the person holding an invitation link sees before creating the account. */
export interface InvitationPreview {
  email: string;
  role: UserRole;
  organizationName: string;
  invitedByName: string | null;
  expiresAt: string;
  /** When true, the person signs in to join. */
  hasAccount: boolean;
}

export interface OrganizationSettings {
  name: string;
  /** Host names that can join by invitation. An empty list allows every domain. */
  allowedEmailDomains: string[];
}

export const API_TOKEN_SCOPES = ["read", "write", "mcp"] as const;
export type ApiTokenScope = (typeof API_TOKEN_SCOPES)[number];

export function isApiTokenScope(value: string): value is ApiTokenScope {
  return (API_TOKEN_SCOPES as readonly string[]).includes(value);
}

export const API_TOKEN_PREFIX = "dash_live_";
export const AGENT_CREDENTIAL_PREFIX = "dash_agent_";
export const REFRESH_TOKEN_PREFIX = "dash_refresh_";

/** `token` is a static bearer token. `oauth` is an agent that connected through the MCP OAuth flow. */
export type ApiTokenKind = "token" | "oauth";

/** An API user can hold only these scopes. MCP access belongs on the Agents page. */
export const API_USER_SCOPES = ["read", "write"] as const;
export type ApiUserScope = (typeof API_USER_SCOPES)[number];

/** Token lifetimes that the API tokens page offers. */
export const API_TOKEN_EXPIRY_DAYS = [7, 30, 90, 180, 365] as const;
export const DEFAULT_API_TOKEN_EXPIRY_DAYS = 90;

/** A soft limit. It stops a collection of old tokens during rotation. */
export const MAX_ACTIVE_API_USER_TOKENS = 10;

/** A named identity for a script or service. It holds one or more tokens, so a token can rotate. */
export interface PublicApiUser {
  id: string;
  /** Null for an API user adopted from a token that had no workspace. */
  workspaceId: string | null;
  name: string;
  scopes: ApiUserScope[];
  createdAt: string;
  /** The most recent use of a token of this API user. Revoked tokens count. */
  lastUsedAt: string | null;
  /** Tokens that are not revoked. Expired tokens are included. Newest first. */
  tokens: PublicApiToken[];
}

export interface PublicApiToken {
  workspaceId: string;
  id: string;
  kind: ApiTokenKind;
  /** The API user that holds this token. Null for an agent token or an OAuth agent. */
  apiUserId: string | null;
  /** The name that the OAuth client registered. Null for a static token. */
  clientName: string | null;
  name: string;
  prefix: string;
  scopes: ApiTokenScope[];
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  /** Agent role. Null when the credential has no stored role. */
  refreshRole?: "data_analyst" | "data_management" | null;
}
