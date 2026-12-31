import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { needsOrganization } from "~/components/OrganizationChooser";
import { FullPageMessage } from "~/components/ui";
import { fetchMe } from "~/lib/session";

export const Route = createFileRoute("/")({
  component: HomeRedirect,
});

function HomeRedirect() {
  const me = useQuery({
    queryKey: ["me"],
    queryFn: fetchMe,
    retry: false,
  });

  if (me.isPending) {
    return <FullPageMessage>Loading workspace…</FullPageMessage>;
  }

  // The dashboards page shows the choice when the server holds more than one organization.
  if (me.data || needsOrganization(me.error)) {
    return <Navigate to="/dashboards" />;
  }

  return <Navigate to="/login" />;
}
