import { expect, test } from "vitest";
import { businessPlan, formatUsd, freePlan, plans, proPlan, usageSummary } from "./plans";

test("formatUsd shows whole dollars with no cents and other amounts with cents", () => {
  expect(formatUsd(0)).toBe("$0");
  expect(formatUsd(29)).toBe("$29");
  expect(formatUsd(0.1)).toBe("$0.10");
  expect(formatUsd(1.5)).toBe("$1.50");
  // A sum of prices can be a little off in floating point. It must show the amount in cents.
  expect(formatUsd(0.1 * 3 * 10)).toBe("$3");
  expect(formatUsd(29 + 444 * 0.1)).toBe("$73.40");
});

test("the three plans keep their names and prices and list the new hours", () => {
  expect(plans.map((plan) => plan.name)).toEqual(["Free", "Pro", "Business"]);
  expect(freePlan.monthlyPrice).toBe(0);
  expect(proPlan.monthlyPrice).toBe(29);
  expect(businessPlan.monthlyPrice).toBe(199);
  expect(freePlan.includedHours).toBe(5);
  expect(proPlan.includedHours).toBe(40);
  expect(businessPlan.includedHours).toBe(300);
  expect(usageSummary(freePlan)).toBe("5 hours included. Then the workspace pauses.");
  expect(usageSummary(proPlan)).toBe("40 hours included, then $0.10 an hour");
  expect(usageSummary(businessPlan)).toBe("300 hours included. Then the workspace pauses.");
});

test("each plan button asks the visitor to contact the team", () => {
  for (const plan of plans) {
    expect(plan.cta).toEqual({ label: "Contact us", href: "mailto:hello@dash.io" });
  }
});
