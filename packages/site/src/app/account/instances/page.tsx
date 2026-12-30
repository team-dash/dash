import { cloudInstancesEnabled } from "@dash/cloud";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { InstancesManager, type PublicCloudInstance } from "~/components/account/instances-manager";
import { pageMetadata } from "~/lib/metadata";
import { contactHref, cta } from "~/lib/site";
import {
  cloudSwitchValue,
  listInstancesForSession,
  publicInstance,
} from "~/server/cloud-instances";
import { getCurrentAccount } from "~/server/current-account";

export const metadata: Metadata = pageMetadata({
  title: "Your instances",
  description: "Dash Cloud instances for your organization.",
  path: "/account/instances/",
  index: false,
});

export const dynamic = "force-dynamic";

/** Owner page for Cloud instances. The switch stays off by default. */
export default async function InstancesPage() {
  if (!cloudInstancesEnabled(cloudSwitchValue())) notFound();
  const current = await getCurrentAccount();
  if (!current) redirect(cta.signIn.href);
  if (current.account.role !== "owner") notFound();
  const rows = await listInstancesForSession(current.organization._id, current.account._id);
  const instances = rows.map(publicInstance) as PublicCloudInstance[];
  return (
    <section aria-labelledby="instances-title">
      <div className="container-x pt-12 pb-20 sm:pt-16 sm:pb-28">
        <header className="border-b border-border pb-8">
          <p className="eyebrow mb-3">Dash Cloud</p>
          <h1
            id="instances-title"
            className="text-[2rem] leading-[1.1] font-semibold tracking-[-0.03em] text-foreground sm:text-[2.5rem]"
          >
            Instances
          </h1>
          <p className="mt-3 text-[1.0625rem] leading-7 text-muted-foreground">
            <a href={contactHref} className="underline">
              Contact us
            </a>{" "}
            to get an instance. You can open, stop, or restore an instance that you already have.{" "}
            <Link href="/account/" className="underline">
              Back to the account
            </Link>
            .
          </p>
        </header>
        <div className="mt-8">
          <InstancesManager initialInstances={instances} />
        </div>
      </div>
    </section>
  );
}
