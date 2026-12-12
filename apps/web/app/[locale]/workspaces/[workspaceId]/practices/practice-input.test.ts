import { describe, expect, it } from "vitest";
import { euroCents, readStep } from "./practice-input";

describe("practice command forms", () => {
  it("preserves exact cents in either language, including a one-cent overrun", () => {
    expect(euroCents("300,01")).toBe(30001);
    expect(euroCents("300.01")).toBe(30001);
    expect(euroCents("1,9")).toBe(190);
    expect(euroCents("0")).toBe(0);
    expect(euroCents("10000000.00")).toBe(1_000_000_000);
    for (const invalid of ["", "0.005", "-1", "1e3", "1.000,00", "10000000.01"]) expect(euroCents(invalid)).toBeNull();
  });

  it("keeps recurrence and supporting evidence in a quote", () => {
    const data = new FormData();
    data.set("amount", "270");
    data.set("recurring", "on");
    data.set("evidence", "  Quote A ");
    expect(readStep("QUOTE", data)).toEqual({ kind: "QUOTE", amountCents: 27000, recurring: true, evidence: "Quote A" });
  });

  it("records the displayed UTC deadline exactly and excludes other methods’ fields", () => {
    const data = new FormData();
    for (const [key, value] of Object.entries({
      method: "ADVICE", title: "Pilot", leadId: "L", endsAt: "2028-02-29T14:00",
      source: "Budget", terms: "One month", fallback: "Stop", rule: "NO_BLOCK", ceiling: "300",
    })) data.set(key, value);
    expect(readStep("OPEN", data)).toBeNull();
    data.append("eligibleIds", "A");
    data.append("eligibleIds", "B");
    expect(readStep("OPEN", data)).toEqual({
      kind: "OPEN", method: "ADVICE", title: "Pilot", leadId: "L", endsAt: "2028-02-29T14:00:00.000Z",
      source: "Budget", terms: "One month", fallback: "Stop", ceilingCents: 30000, eligibleIds: ["A", "B"],
    });
    data.append("eligibleIds", "L");
    expect(readStep("OPEN", data)).toBeNull();
    data.set("method", "SHIFT");
    data.set("endsAt", "2027-02-29T14:00");
    expect(readStep("OPEN", data)).toBeNull();
  });

  it("never substitutes a vote for an empty or invalid selection", () => {
    const data = new FormData();
    data.set("evidence", "A conflict");
    expect(readStep("RESPOND", data)).toBeNull();
    data.set("choice", "UNKNOWN");
    expect(readStep("RESPOND", data)).toBeNull();
    data.set("choice", "BLOCK");
    expect(readStep("RESPOND", data)).toEqual({ kind: "RESPOND", choice: "BLOCK", evidence: "A conflict" });
  });
});
