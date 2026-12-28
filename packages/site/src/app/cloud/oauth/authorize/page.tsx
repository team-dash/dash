import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { GatewayConsent } from "~/components/cloud/gateway-consent";
import { pageMetadata } from "~/lib/metadata";
import { gatewayPathOn } from "~/server/cloud-gateway";
import { getCurrentAccount } from "~/server/current-account";

export const dynamic = "force-dynamic";

export const metadata: Metadata = pageMetadata({
  title: "Authorize an agent",
  description: "Authorize an MCP client for one Dash Cloud instance and workspace.",
  path: "/cloud/oauth/authorize/",
  index: false,
});

export default async function GatewayAuthorizePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!gatewayPathOn()) redirect("/");
  const current = await getCurrentAccount();
  const params = await searchParams;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === "string") query.set(key, value);
  }
  const search = query.toString() ? `?${query.toString()}` : "";
  if (!current) {
    redirect(`/login/?next=${encodeURIComponent(`/cloud/oauth/authorize/${search}`)}`);
  }
  return (
    <section aria-labelledby="gateway-consent-title">
      <div className="container-x pt-12 pb-20">
        <h1 id="gateway-consent-title" className="text-[2rem] font-semibold">
          Authorize an agent
        </h1>
        <p className="mt-3 text-muted-foreground">
          Select the organization instance and workspace. Then review the scopes.
        </p>
        <div className="card mt-8 bg-background p-6">
          <GatewayConsent query={search} />
        </div>
      </div>
    </section>
  );
}
