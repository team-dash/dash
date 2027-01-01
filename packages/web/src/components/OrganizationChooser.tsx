import { useEffect } from "react";
import type { AccountOrganizations } from "@dash/core";
import { USER_ROLE_LABELS } from "@dash/core";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "~/lib/api";
import { organizationHref, pageOrganizationId } from "~/lib/organization";
import { AuthCard, FullPageMessage } from "./ui";

export function useAccountOrganizations(enabled = true) {
  return useQuery({
    queryKey: ["account-organizations"],
    queryFn: () => api<AccountOrganizations>("/api/account/organizations"),
    enabled,
  });
}

/** The organization of this page. A page of a person with one organization can have no organization in its address. */
export function useOrganizationName(): string | undefined {
  const organizations = useAccountOrganizations().data?.organizations;
  const id = pageOrganizationId();
  return (id ? organizations?.find((item) => item.id === id) : organizations?.[0])?.name;
}

/** True for an answer that the person can solve with a choice of organization. */
export function needsOrganization(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    (error.code === "organization_required" || error.code === "organization_not_found")
  );
}

/**
 * The list of organizations of the signed-in person. Each link loads the full
 * page, because a page belongs to one organization until it closes.
 */
export function OrganizationChooser({ href, notFound }: { href: string; notFound: boolean }) {
  const account = useAccountOrganizations();
  const organizations = account.data?.organizations ?? [];
  const only = !notFound && organizations.length === 1 ? organizations[0]?.id : undefined;

  useEffect(() => {
    if (only) window.location.replace(organizationHref(href, only));
  }, [only, href]);

  if (account.isPending || only) return <FullPageMessage>Loading organizations…</FullPageMessage>;
  if (account.isError) {
    return <FullPageMessage tone="error">Could not load your organizations. Refresh this page to try again.</FullPageMessage>;
  }
  return (
    <AuthCard
      title={notFound ? "Organization not found" : "Select an organization"}
      subtitle={
        notFound
          ? "This organization does not exist, or you are not a member of it."
          : `You are signed in as ${account.data.account.email}.`
      }
    >
      {organizations.length === 0 ? (
        <p className="text-muted-foreground">
          {account.data.stopped.length > 0
            ? `${account.data.stopped.join(", ")} is suspended. Contact the person who runs this server.`
            : "You are not a member of an organization. Ask an administrator for an invite link."}
        </p>
      ) : (
        <ul className="space-y-1">
          {organizations.map((item) => (
            <li key={item.id}>
              <a className="menu-item" href={organizationHref(notFound ? "/dashboards" : href, item.id)}>
                <span className="min-w-0 flex-1 truncate font-medium">{item.name}</span>
                <span className="text-[13px] text-muted-foreground">{USER_ROLE_LABELS[item.role]}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
      {account.data.account.systemAdmin ? (
        <Link to="/system" className="link">
          Manage this server
        </Link>
      ) : null}
    </AuthCard>
  );
}
