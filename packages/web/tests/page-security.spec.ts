import { expect, test } from "@playwright/test";

/** `playwright.config.ts` starts this server with many organizations. */
const LOGIN = "/login";

test("a page works under its policy, and an injected script does not run", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && /Content Security Policy|hydrat/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
  await page.emulateMedia({ colorScheme: "dark" });
  const response = await page.goto(LOGIN);
  expect(response?.headers()["content-security-policy"]).toContain("script-src 'self' 'nonce-");
  // The heading comes from a request of the page script. The class comes from the script in the head.
  await expect(page.getByRole("heading", { name: /Create an organization|Welcome back/ })).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/dark/);
  expect(problems).toEqual([]);

  const ran = await page.evaluate(async () => {
    const target = window as typeof window & { injected?: string[] };
    target.injected = [];
    const script = document.createElement("script");
    script.textContent = "window.injected.push('script')";
    document.body.append(script);
    const holder = document.createElement("div");
    holder.innerHTML = `<img src="data:," onerror="window.injected.push('handler')">`;
    document.body.append(holder);
    await new Promise((resolve) => setTimeout(resolve, 300));
    return target.injected;
  });
  expect(ran).toEqual([]);
});

test("each page gets a new nonce", async ({ request }) => {
  const nonce = async () => /'nonce-([^']+)'/.exec((await request.get(LOGIN)).headers()["content-security-policy"] ?? "")?.[1];
  const [first, second] = [await nonce(), await nonce()];
  expect(first).toBeTruthy();
  expect(second).not.toBe(first);
});
