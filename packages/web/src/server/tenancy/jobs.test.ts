import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { requireOrganization } from "./context.ts";
import { organizationJob } from "./jobs.ts";
import { createOrganization } from "./provisioning.ts";
import { organizations, setOrganizationSuspended } from "./registry.ts";
import { destroyTenancy, useFreshTenancy } from "./test-tenancy.ts";

beforeEach(useFreshTenancy);
afterEach(destroyTenancy);

const ids = async () => (await (await organizations()).find().sort({ createdAt: 1, _id: 1 }).toArray()).map((row) => row._id);

it("runs a job for active organizations only", async () => {
  const [one, two] = [await createOrganization("One"), await createOrganization("Two")];
  await setOrganizationSuspended(two.id, true);
  const seen: string[] = [];
  await organizationJob("test", ids, async () => (seen.push(requireOrganization().id), false))();
  expect(seen).toEqual([one.id]);
});

it("lets the other organizations run while one is slow, busy, or fails", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  for (const name of ["slow", "busy", "broken", "quiet"]) await createOrganization(name);
  let release = () => {};
  const slow = new Promise<void>((resolve) => (release = resolve));
  const seen: string[] = [];
  let busyTurns = 5;
  const tick = organizationJob(
    "test",
    ids,
    async () => {
      const { name } = requireOrganization();
      seen.push(name);
      if (name === "slow") await slow;
      if (name === "broken") throw new Error("broken");
      return name === "busy" && (busyTurns -= 1) > 0;
    },
    2,
  );
  const first = tick();
  await vi.waitFor(() => expect(seen.filter((name) => name === "busy")).toHaveLength(5));
  // The busy organization gave a turn to the others before it finished its work.
  expect(seen.indexOf("quiet")).toBeLessThan(seen.lastIndexOf("busy"));
  // A later tick runs the free organizations and does not start the slow one again.
  await vi.waitFor(async () => {
    await tick();
    expect(seen.filter((name) => name === "quiet").length).toBeGreaterThan(1);
  });
  expect(seen.filter((name) => name === "slow")).toHaveLength(1);
  release();
  await first;
});
