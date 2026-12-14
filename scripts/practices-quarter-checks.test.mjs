import { describe, expect, it } from "vitest";
import { checkDirectory, days, instant } from "./practices-quarter-checks";

const plans = [{ caseId: "desk", fallback: "Close", changes: [
  [10, "OPEN"], [12, "ACTIVE", "Sage"], [30, "EXPIRED"],
] }];
function snapshot(day, fields = {}) {
  const active = day >= 12 && day < 30;
  return {
    now: instant(day), hasMore: false, total: Number(day >= 10), activeTotal: Number(active),
    items: day < 10 ? [] : [{
      caseId: "desk", fallback: "Close", phase: active ? "ACTIVE" : day < 12 ? "OPEN" : "EXPIRED",
      owner: active ? "Sage" : null, applies: active ? "TERMS" : "FALLBACK", ...fields,
    }],
  };
}

describe("quarter rehearsal expectations", () => {
  it("covers every day in the first quarter and changes authority at the boundary", () => {
    expect(instant(1)).toBe("2027-01-01T09:00:00.000Z");
    expect(instant(days)).toBe("2027-03-31T09:00:00.000Z");
    for (let day = 1; day <= days; day++) checkDirectory(day, plans, snapshot(day));
  });

  it.each([
    ["shift ownership", { owner: "Sage" }], ["operative terms", { applies: "TERMS" }],
    ["phase", { phase: "ACTIVE" }], ["fallback text", { fallback: "Open" }],
    ["private fields", { eligibleIds: ["hidden"] }], ["missing record", { caseId: "other" }],
  ])("rejects misleading handoffs at expiry · %s", (message, fields) => {
    expect(() => checkDirectory(30, plans, snapshot(30, fields))).toThrow(message);
  });
});
