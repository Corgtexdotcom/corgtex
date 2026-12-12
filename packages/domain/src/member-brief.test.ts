import { describe, expect, it } from "vitest";
import { getMemberBrief, practiceSignal } from "./member-brief";
import { effectivePractice, nextPractice } from "./practice-rules";
import type { PracticeContext, PracticeSetup, PracticeState, PracticeStep } from "./practice-types";

const now = "2027-02-10T10:00:00.000Z";
const endsAt = "2027-02-12T10:00:00.000Z";
const activeIds = ["admin", "lead", "reviewer", "delegate", "visitor"];
function ctx(memberId: string, overrides: Partial<PracticeContext> = {}): PracticeContext {
  return { memberId, isAdmin: memberId === "admin", activeIds, now, ...overrides };
}

function open(setup: Partial<PracticeSetup> = {}) {
  return nextPractice(null, {
    kind: "OPEN", title: "Repair café", terms: "Cover Saturday morning", source: "Meeting 7", fallback: "Keep closed",
    leadId: "lead", method: "SHIFT", eligibleIds: ["reviewer", "delegate"], endsAt, ...setup,
  }, ctx("admin"));
}

function step(state: PracticeState, memberId: string, action: PracticeStep) {
  return nextPractice(state, action, ctx(memberId));
}

function today(state: PracticeState, memberId: string, overrides: Partial<PracticeContext> = {}) {
  const viewer = ctx(memberId, overrides);
  return practiceSignal("today", effectivePractice(state, viewer), viewer);
}

function team(state: PracticeState, overrides: Partial<PracticeContext> = {}) {
  const viewer = ctx("visitor", overrides);
  return practiceSignal("team", effectivePractice(state, viewer), viewer);
}

describe("brief signals from authoritative practice transitions", () => {
  it("suppresses a passed shift for this member only, then distinguishes claiming and releasing it", () => {
    const shift = open();
    expect(today(shift, "visitor")).toBeNull();
    expect(today(shift, "lead")).toBeNull();
    expect(today(shift, "reviewer")).toBe("CLAIM");
    const passed = step(shift, "reviewer", { kind: "PASS" });
    expect(today(passed, "reviewer")).toBeNull();
    expect(today(passed, "delegate")).toBe("CLAIM");
    expect(team(passed)).toBe("VACANT");
    const filled = step(passed, "delegate", { kind: "CLAIM" });
    expect(team(filled)).toBe("COVERED");
    expect(today(filled, "delegate")).toBe("MINE");
    const released = step(filled, "delegate", { kind: "RELEASE" });
    expect(team(released)).toBe("VACANT");
    expect(today(released, "delegate")).toBe("CLAIM");
    expect(today(released, "reviewer")).toBeNull();
  });

  it("does not count an expired, stopped or revoked claim as current work", () => {
    const state = step(open(), "reviewer", { kind: "CLAIM" });
    expect(team(state, { now: endsAt })).toBeNull();
    expect(today(state, "reviewer", { now: endsAt })).toBeNull();
    expect(team(state, { activeIds: ["lead", "delegate"] })).toBe("VACANT");
    expect(today(state, "reviewer", { activeIds: ["lead", "delegate"] })).toBeNull();
    expect(today(state, "delegate", { activeIds: ["delegate", "reviewer"] })).toBe("REVIEW");
    const stopped = step(state, "lead", { kind: "STOP", evidence: "Cancelled" });
    expect(team(stopped)).toBeNull();
    expect(today(stopped, "reviewer")).toBeNull();
  });

  it("requests input only once per current quotation and does not prompt the lead to decide early", () => {
    const state = open({ method: "ADVICE", ceilingCents: 20_000 });
    expect(today(state, "lead")).toBe("QUOTE");
    expect(today(state, "reviewer")).toBeNull();
    const quote = { kind: "QUOTE", amountCents: 0, recurring: false, evidence: "No charge" } as const;
    const quoted = step(state, "lead", quote);
    expect(today(quoted, "lead")).toBeNull();
    expect(today(quoted, "reviewer")).toBe("ADVISE");
    const advice = { kind: "ADVISE", evidence: "Check cancellation" } as const;
    const advised = step(quoted, "reviewer", advice);
    expect(today(advised, "reviewer")).toBeNull();
    expect(today(advised, "lead")).toBeNull();
    const ready = step(advised, "delegate", advice);
    expect(today(ready, "lead")).toBe("DECIDE");
    const replacement = step(ready, "lead", { ...quote, amountCents: 100 });
    expect(today(replacement, "reviewer")).toBe("ADVISE");
    expect(today(replacement, "lead")).toBeNull();
    const active = step(ready, "lead", { kind: "DECIDE", evidence: "Confirmed" });
    expect(team(active)).toBe("ACTIVE");
    expect(today(active, "lead")).toBeNull();
  });

  it("separates a missing consent reply, a live objection and a revision without borrowed votes", () => {
    const state = open({ method: "CONSENT" });
    expect(today(state, "lead")).toBeNull();
    expect(today(state, "reviewer")).toBe("RESPOND");
    expect(team(state)).toBe("OPEN");
    const objection = step(state, "reviewer", { kind: "RESPOND", choice: "BLOCK", evidence: "No transport" });
    expect(team(objection)).toBe("BLOCKED");
    expect(today(objection, "lead")).toBe("REVISE");
    expect(today(objection, "reviewer")).toBeNull();
    expect(today(objection, "delegate")).toBe("RESPOND");
    const revision = step(objection, "lead", { kind: "REVISE", terms: "Move to Friday", evidence: "Restore access" });
    expect(today(revision, "reviewer")).toBe("RESPOND");
    expect(team(revision)).toBe("OPEN");
  });

  it.each(["MAJORITY", "NO_BLOCK"] as const)("never presents a blocked %s ballot as an approval", rule => {
    const state = open({ method: "BALLOT", rule });
    const yes = step(state, "reviewer", { kind: "RESPOND", choice: "YES", evidence: "Agreed" });
    const blocked = step(yes, "delegate", { kind: "RESPOND", choice: "BLOCK", evidence: "No accessible entry" });
    expect(today(blocked, "lead")).toBe("BLOCKED");
    expect(team(blocked)).toBe("BLOCKED");
    expect(today(blocked, "delegate")).toBeNull();
    expect(today(blocked, "visitor")).toBeNull();
    expect(today(blocked, "lead", { activeIds: ["lead", "reviewer"] })).toBe("REVIEW");
  });

  it("does not infer approval from a readable vote count while responses are missing", () => {
    let state = open({ method: "BALLOT", rule: "MAJORITY", eligibleIds: ["lead", "reviewer", "delegate"] });
    const yes = { kind: "RESPOND", choice: "YES", evidence: "Agreed" } as const;
    for (const id of ["reviewer", "delegate"]) state = step(state, id, yes);
    expect(today(state, "lead")).toBe("RESPOND");
    expect(today(step(state, "lead", yes), "lead")).toBe("DECIDE");
  });

  it.each([0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER])("rejects unsafe page %s before reading", async page => {
    await expect(getMemberBrief({ kind: "agent", authProvider: "bootstrap", label: "test", workspaceIds: [] },
      "workspace", { page, view: "today", commitments: true, practices: true })).rejects.toMatchObject({ status: 400 });
  });
});
