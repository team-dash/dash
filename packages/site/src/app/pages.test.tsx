import type { Metadata } from "next";
import type { ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { SiteFooter } from "~/components/site-footer";
import { SiteHeader } from "~/components/site-header";
import { accountPaths, contactHref, site, sitePaths } from "~/lib/site";
import nextConfig from "../../next.config";
import LoginPage, { dynamic as loginDynamic, metadata as loginMetadata } from "./login/page";
import NotFound from "./not-found";
import OpenSourcePage, { metadata as openSourceMetadata } from "./open-source/page";
import HomePage, { metadata as homeMetadata } from "./page";
import PricingPage, { metadata as pricingMetadata } from "./pricing/page";
import PrivacyPolicyPage, { metadata as privacyMetadata } from "./privacy-policy/page";
import WaitlistPage, { metadata as waitlistMetadata } from "./waitlist/page";

type PagePath = (typeof sitePaths)[number] | (typeof accountPaths)[number];

const pages: Record<PagePath, { Page: ComponentType; metadata: Metadata }> = {
  "/": { Page: HomePage, metadata: homeMetadata },
  "/pricing/": { Page: PricingPage, metadata: pricingMetadata },
  "/open-source/": { Page: OpenSourcePage, metadata: openSourceMetadata },
  "/privacy-policy/": { Page: PrivacyPolicyPage, metadata: privacyMetadata },
  "/login/": { Page: LoginPage, metadata: loginMetadata },
  "/waitlist/": { Page: WaitlistPage, metadata: waitlistMetadata },
};

const pagePaths: readonly string[] = [...sitePaths, ...accountPaths];

/** Renders a page inside the shared header and footer, as the root layout does. */
function render(Page: ComponentType): string {
  return renderToStaticMarkup(
    <>
      <SiteHeader />
      <main id="main">
        <Page />
      </main>
      <SiteFooter />
    </>,
  );
}

const rendered = new Map<string, string>([
  ...Object.entries(pages).map(([path, { Page }]) => [path, render(Page)] as const),
  ["404", render(NotFound)],
]);

function attributeValues(html: string, name: string): string[] {
  return [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, "g"))].map((match) =>
    (match[1] ?? "").replaceAll("&amp;", "&"),
  );
}

/** Reads the href of each anchor. A resource link is not a page. */
function anchorHrefs(html: string): string[] {
  return [...html.matchAll(/<a\b[^>]*?\shref="([^"]*)"/g)].map((match) =>
    (match[1] ?? "").replaceAll("&amp;", "&"),
  );
}

// An address that changes before launch must change in `src/lib/site.ts` only.
const allowedExternal = new Set<string>([
  ...Object.values(site).filter((value) => /^https?:\/\//.test(value)),
  contactHref,
]);

/** Removes the query of a mailto link. A subject line does not change the address. */
function address(href: string): string {
  return href.startsWith("mailto:") ? (href.split("?")[0] ?? href) : href;
}

describe.each([...rendered.keys()])("page %s", (key) => {
  const html = rendered.get(key) ?? "";

  test("each internal link opens a page of the site, and each anchor exists there", () => {
    const internal = anchorHrefs(html).filter((href) => /^[/#]/.test(href));
    expect(internal.length).toBeGreaterThan(0);

    for (const href of internal) {
      const [path = "", hash] = href.split("#");
      const target = path === "" ? key : path;
      expect(pagePaths, `${href} opens no page`).toContain(target);
      if (hash) {
        const ids = attributeValues(rendered.get(target) ?? "", "id");
        expect(ids, `${href} points to no element`).toContain(hash);
      }
    }
  });

  test("each external link uses an address from src/lib/site.ts", () => {
    const external = anchorHrefs(html).filter((href) => !/^[/#]/.test(href));
    for (const href of external) {
      expect(allowedExternal, `${href} is not in src/lib/site.ts`).toContain(address(href));
    }
  });

  test("the page has exactly one h1", () => {
    expect(html.match(/<h1[\s>]/g) ?? []).toHaveLength(1);
  });
});

test("the sign-in page reads AUTH_PASSWORDLESS for each request", () => {
  expect(loginDynamic).toBe("force-dynamic");
});

test.each([...accountPaths])("search engines do not index the account page %s", (path) => {
  expect(pages[path].metadata.robots).toMatchObject({ index: false });
});

test.each([...sitePaths])("search engines can index the public page %s", (path) => {
  expect(pages[path].metadata.robots ?? {}).not.toMatchObject({ index: false });
});

const privacyPlaceholders = [
  "[COMPANY LEGAL NAME]",
  "[COMPANY ADDRESS]",
  "[EFFECTIVE DATE]",
  "[DATA PROTECTION OFFICER]",
  "[EU OR UK REPRESENTATIVE]",
  "[HOSTING REGION]",
  "[MONGODB HOST]",
  "[TRANSFER SAFEGUARD]",
  "[LEGAL BASIS REVIEW]",
  "[ACCOUNT RETENTION]",
  "[DATASET RETENTION]",
  "[LOG RETENTION PERIOD]",
  "[SUPERVISORY AUTHORITY]",
  "[RESPONSE TIME]",
  "[CCPA STATUS]",
  "[AUTHORIZED AGENT PROCESS]",
  "[CHANGE NOTICE]",
  "[MINIMUM AGE]",
];

test("the footer links to the privacy policy", () => {
  const html = rendered.get("/") ?? "";
  expect(html).toContain('href="/privacy-policy/"');
  expect(html).toContain("Privacy Policy");
});

test("the privacy policy shows each missing legal fact and the storage mechanisms", () => {
  const html = rendered.get("/privacy-policy/") ?? "";
  for (const placeholder of privacyPlaceholders) {
    expect(html, placeholder).toContain(placeholder);
  }
  expect(html).toContain("dash_cloud_session");
  expect(html).toContain("scrypt");
  expect(html).toContain("AES-256-GCM");
  expect(html).toContain("dash_seed_manifest");
  expect(html).toContain("DEMO_ENVIRONMENT");
  expect(html).toContain("Resend");
  expect(html).toContain("Better Auth");
  expect(html).toContain("AUTH_PASSWORDLESS");
  expect(html).toContain("5 minutes");
  expect(html).toContain("agent_credentials");
  expect(html).toContain("refresh_schedules");
  expect(html).toContain("refresh_jobs_v2");
  expect(html).toContain("schema_snapshots");
  expect(html).toContain("whether a column can be null");
  expect(html).toContain("data_analyst");
  expect(html).toContain("data_management");
  expect(html).toContain("90 days");
  expect(html).toContain("at most 3 versions");
  expect(html).toContain("waitlist");
  expect(html).toContain("contact you about access");
  expect(html).toContain("The website waitlist limit stores the client address for 15 minutes.");
  expect(html).not.toContain("Google Analytics");
});

test("the short privacy path opens the privacy policy", async () => {
  const redirects = await nextConfig.redirects?.();
  expect(redirects).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        source: "/privacy",
        destination: "/privacy-policy/",
        permanent: true,
      }),
      expect.objectContaining({
        source: "/privacy/",
        destination: "/privacy-policy/",
        permanent: true,
      }),
      expect.objectContaining({
        source: "/register",
        destination: "/waitlist/",
        permanent: true,
      }),
      expect.objectContaining({
        source: "/register/",
        destination: "/waitlist/",
        permanent: true,
      }),
    ]),
  );
});

test("the pricing page lists the plan hours and opens the waitlist from each plan", () => {
  const html = rendered.get("/pricing/") ?? "";
  expect(html).toContain("5 hours included");
  expect(html).toContain("40 hours included, then $0.10 an hour");
  expect(html).toContain("300 hours included");
  expect(html).toContain("$0");
  expect(html).toContain("$29");
  expect(html).toContain("$199");
  expect(html).toContain("Free");
  expect(html).toContain("Pro");
  expect(html).toContain("Business");
  expect(html).toContain("Enterprise");
  for (const id of ["free", "pro", "business"]) {
    const card = html.split(`id="plan-${id}"`)[1]?.split("</article>")[0] ?? "";
    expect(card, id).toContain("Join the waitlist");
    expect(card, id).toContain('href="/waitlist/"');
    expect(card, id).not.toContain("Contact us");
  }
  const enterprise = html.split('id="option-enterprise"')[1]?.split("</article>")[0] ?? "";
  expect(enterprise).toContain("Contact us");
  expect(enterprise).toContain(`href="${contactHref}"`);
  expect(html).not.toContain("Start for free");
  expect(html).not.toContain("300 hours included, then");
  expect(html).not.toContain("Always on. Each hour is included.");
});

test("public pages do not offer account creation", () => {
  for (const [path, html] of rendered) {
    expect(html, path).not.toContain("Create an account");
    expect(html, path).not.toContain("Create account");
    expect(html, path).not.toContain('href="/register/"');
  }
});
