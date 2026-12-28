import { cloudInstancesEnabled } from "@dash/cloud";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AccountOverview } from "~/components/account/account-overview";
import { formatUsd, freePlan, plans, priceUnit } from "~/content/plans";
import { pageMetadata } from "~/lib/metadata";
import { cta } from "~/lib/site";
import { cloudSwitchValue } from "~/server/cloud-instances";
import { getCurrentAccount } from "~/server/current-account";

export const metadata: Metadata = pageMetadata({
  title: "Your account",
  description: "Your Dash Cloud account and organization.",
  path: "/account/",
  index: false,
});

/** Reads the session for each request. A visitor with no session goes to the sign-in page. */
export default async function AccountPage() {
  const current = await getCurrentAccount();
  if (!current) redirect(cta.signIn.href);

  const { account, organization } = current;
  // An organization from before the three plans has the plan "cloud". No organization pays yet, so it shows as Free.
  const plan = plans.find((candidate) => candidate.id === organization.plan) ?? freePlan;
  return (
    <AccountOverview
      name={account.name}
      email={account.email}
      memberSince={account.createdAt}
      organization={{
        name: organization.name,
        planName: plan.name,
        price: formatUsd(plan.monthlyPrice),
        priceUnit,
      }}
      instancesHref={
        cloudInstancesEnabled(cloudSwitchValue()) && account.role === "owner"
          ? "/account/instances/"
          : undefined
      }
    />
  );
}
