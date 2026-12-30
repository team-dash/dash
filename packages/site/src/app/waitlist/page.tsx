import type { Metadata } from "next";
import { WaitlistForm } from "~/components/waitlist/waitlist-form";
import { pageMetadata } from "~/lib/metadata";

const description =
  "Join the Dash Cloud waitlist. We store your email so we can contact you about access.";

export const metadata: Metadata = pageMetadata({
  title: "Join the waitlist",
  description,
  path: "/waitlist/",
  index: false,
});

export default function WaitlistPage() {
  return (
    <section className="h-full bg-surface" aria-labelledby="waitlist-title">
      <div className="container-x flex flex-col items-center pt-14 pb-20 sm:pt-20 sm:pb-28">
        <div className="w-full max-w-md">
          <div className="text-center">
            <p className="eyebrow mb-3">Dash Cloud</p>
            <h1
              id="waitlist-title"
              className="text-[2rem] leading-[1.1] font-semibold tracking-[-0.03em] text-balance text-foreground sm:text-[2.5rem]"
            >
              Join the Dash Cloud waitlist.
            </h1>
            <p className="mt-3 text-[1.0625rem] leading-7 text-muted-foreground text-pretty">
              Contact us if you need an instance. Leave your email. Dash stores the request so the
              team can contact you about access.
            </p>
          </div>

          <div className="card mt-8 bg-background p-6 shadow-xs sm:p-8">
            <WaitlistForm />
          </div>
        </div>
      </div>
    </section>
  );
}
