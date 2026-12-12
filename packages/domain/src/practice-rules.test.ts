import { describe, expect, it } from "vitest";
import { practiceActions, previewRule } from "./practice-preview";
import { effectivePractice, nextPractice } from "./practice-rules";
import type { PracticeChoice, PracticeContext, PracticeRule, PracticeSetup, PracticeState, PracticeStep, RuleOutcome } from "./practice-types";

const now = "2026-09-01T10:00:00.000Z";
const endsAt = "2026-09-29T10:00:00.000Z";
const activeIds = ["issuer", "lead", "a", "b", "c", "d", "e", "other"];
const grant: PracticeStep = {
  kind: "OPEN", method: "SHIFT", leadId: "lead", eligibleIds: ["a", "b"], title: "Saturday session",
  source: "Host mandate v2", terms: "Host the repair table", fallback: "Leave the table unstaffed", endsAt,
};
const trial: Partial<PracticeSetup> = {
  method: "CONSENT", title: "Test pickup hours", terms: "Move pickup to 18:00", fallback: "Keep pickup at 17:00",
};
const decide = { kind: "DECIDE", evidence: "Reviewed the new terms and all replies." } as const;
const stop = { kind: "STOP", evidence: "Restore the original plan." } as const;
const quote = { kind: "QUOTE", amountCents: 27_000, recurring: false, evidence: "Trial for one month" } as const;
const advise = { kind: "ADVISE", evidence: "Keep the original service available." } as const;
const revise = { kind: "REVISE", terms: "Allow pickup at 17:00–18:30", evidence: "Preserve early pickup." } as const;

function ctx(memberId: string, overrides: Partial<PracticeContext> = {}): PracticeContext {
  return { memberId, activeIds, isAdmin: memberId === "issuer", now, ...overrides };
}

function open(options: Partial<PracticeSetup> = {}) {
  return nextPractice(null, { ...grant, ...options }, ctx("issuer"));
}

function respond(state: PracticeState, memberId: string, choice: PracticeChoice) {
  return nextPractice(state, { kind: "RESPOND", choice, evidence: "Considered the current terms." }, ctx(memberId));
}

function rejects(state: PracticeState | null, step: PracticeStep, actor: PracticeContext, code: string) {
  expect(() => nextPractice(state, step, actor)).toThrow(expect.objectContaining({ code }));
}

describe("practice authority and timing", () => {
  it("requires an administrator, a source, a fallback and a fixed active list", () => {
    rejects(null, grant, ctx("lead"), "FORBIDDEN");
    rejects(null, grant, ctx("issuer", { activeIds: ["lead", "a", "b"] }), "FORBIDDEN");
    rejects(null, { ...grant, leadId: "absent" }, ctx("issuer"), "FORBIDDEN");
    rejects(null, { ...grant, eligibleIds: ["a", "absent"] }, ctx("issuer"), "FORBIDDEN");
    for (const options of [{ eligibleIds: [] }, { eligibleIds: ["a", "a"] }, { source: " " }, { fallback: "" },
      { endsAt: now }, { endsAt: "invalid" }, { ceilingCents: 100 }, { method: "BALLOT" as const }]) {
      rejects(null, { ...grant, ...options }, ctx("issuer"), "INVALID_INPUT");
    }
    const state = open();
    expect(state).toMatchObject({ openedAt: now, issuerId: "issuer", phase: "OPEN", revision: 1 });
    rejects(state, grant, ctx("issuer"), "INVALID_STATE");
    rejects(null, { kind: "PASS" }, ctx("a"), "INVALID_STATE");
  });

  it("holds a case for a missing lead, without depending on continued membership of the original recorder", () => {
    const state = open();
    const afterIssuer = ctx("a", { activeIds: ["lead", "a", "b"] });
    const afterLead = ctx("a", { activeIds: ["issuer", "a", "b"] });
    expect(effectivePractice(state, afterIssuer)).toEqual(state);
    expect(effectivePractice(state, afterLead).phase).toBe("REVIEW");
    rejects(state, { kind: "CLAIM" }, afterLead, "INVALID_STATE");
    expect(nextPractice(state, stop, { ...afterLead, memberId: "issuer", isAdmin: true }).phase).toBe("STOPPED");
  });

  it.each<Partial<PracticeSetup>>([{}, { method: "ADVICE", ceilingCents: 0 }, trial, { method: "BALLOT", rule: "MAJORITY" }])(
    "enforces the half-open interval for %o without a worker", options => {
      const state = open(options);
      const expired = ctx("lead", { now: endsAt });
      const lastMoment = ctx("lead", { now: "2026-09-29T09:59:59.999Z" });
      const beforeStart = ctx("lead", { now: "2026-09-01T09:59:59.999Z" });
      expect(effectivePractice(state, beforeStart).phase).toBe("REVIEW");
      expect(effectivePractice(state, lastMoment)).toEqual(state);
      expect(effectivePractice(state, expired).phase).toBe("EXPIRED");
      expect(practiceActions(state, expired)).toEqual([]);
      rejects(state, stop, expired, "INVALID_STATE");
      expect(effectivePractice(effectivePractice(state, expired), lastMoment).phase).toBe("EXPIRED");
    },
  );
});

describe("qualified temporary work", () => {
  it("never treats passing or silence as acceptance, and permits a fresh voluntary claim", () => {
    const state = open();
    const passed = nextPractice(state, { kind: "PASS" }, ctx("a"));
    expect(passed.phase).toBe("OPEN");
    expect(passed.ownerId).toBeUndefined();
    expect(practiceActions(passed, ctx("a"))).toEqual(["CLAIM"]);
    rejects(passed, { kind: "CLAIM" }, ctx("lead"), "FORBIDDEN");
    rejects(passed, { kind: "CLAIM" }, ctx("issuer"), "FORBIDDEN");
    const claimed = nextPractice(passed, { kind: "CLAIM" }, ctx("a"));
    expect(claimed).toMatchObject({ phase: "ACTIVE", ownerId: "a", passed: [] });
    rejects(claimed, { kind: "CLAIM" }, ctx("b"), "INVALID_STATE");
    rejects(claimed, { kind: "RELEASE" }, ctx("b"), "FORBIDDEN");
    const released = nextPractice(claimed, { kind: "RELEASE" }, ctx("a"));
    expect(released.ownerId).toBeUndefined();
    expect(nextPractice(released, { kind: "CLAIM" }, ctx("b")).ownerId).toBe("b");
  });

  it("clears expired and revoked claims without assigning anyone by default", () => {
    const claimed = nextPractice(open(), { kind: "CLAIM" }, ctx("a"));
    const afterDeparture = ctx("b", { activeIds: ["issuer", "lead", "b"] });
    const reopened = effectivePractice(claimed, afterDeparture);
    expect(reopened.ownerId).toBeUndefined();
    expect(reopened.phase).toBe("OPEN");
    expect(effectivePractice(reopened, ctx("a")).ownerId).toBeUndefined();
    expect(nextPractice(claimed, { kind: "CLAIM" }, afterDeparture).ownerId).toBe("b");
    expect(effectivePractice(claimed, ctx("lead", { activeIds: ["lead"] })).phase).toBe("REVIEW");
    const expired = ctx("a", { now: endsAt });
    expect(effectivePractice(claimed, expired).ownerId).toBeUndefined();
    rejects(claimed, { kind: "CLAIM" }, expired, "INVALID_STATE");
    const stopped = nextPractice(claimed, stop, ctx("lead"));
    expect(stopped.ownerId).toBeUndefined();
    rejects(stopped, { kind: "CLAIM" }, ctx("a"), "INVALID_STATE");
  });
});

describe("one-time advice mandate", () => {
  const setup = { method: "ADVICE", ceilingCents: 30_000 } as const;

  it("rejects inconsistent mandates, recurring fees, a one-cent excess and invalid amounts", () => {
    for (const options of [{ ceilingCents: -1 }, { ceilingCents: 0.5 }, { ceilingCents: undefined }, { eligibleIds: ["lead"] }]) {
      rejects(null, { ...grant, ...setup, ...options }, ctx("issuer"), "INVALID_INPUT");
    }
    const state = open(setup);
    rejects(state, quote, ctx("issuer"), "FORBIDDEN");
    for (const amountCents of [30_001, 30_100]) {
      rejects(state, { ...quote, amountCents }, ctx("lead"), "OUT_OF_SCOPE");
    }
    rejects(state, { ...quote, amountCents: 0, recurring: true }, ctx("lead"), "OUT_OF_SCOPE");
    for (const amountCents of [-1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      rejects(state, { ...quote, amountCents }, ctx("lead"), "INVALID_INPUT");
    }
    expect(nextPractice(state, { ...quote, amountCents: 30_000 }, ctx("lead")).amountCents).toBe(30_000);
  });

  it("binds advice to the quote, requires every voice and records why dissent was set aside", () => {
    const state = open(setup);
    rejects(state, advise, ctx("a"), "INVALID_STATE");
    const quoted = nextPractice(state, quote, ctx("lead"));
    rejects(quoted, advise, ctx("other"), "FORBIDDEN");
    rejects(quoted, { kind: "ADVISE", evidence: "   " }, ctx("a"), "INVALID_INPUT");
    const first = nextPractice(quoted, advise, ctx("a"));
    rejects(first, decide, ctx("lead"), "INVALID_STATE");
    const ready = nextPractice(first, { kind: "ADVISE", evidence: "Prefer the existing tool." }, ctx("b"));
    const changed = nextPractice(ready, { ...quote, evidence: "Different vendor at the same price" }, ctx("lead"));
    expect(changed).toMatchObject({ advice: {}, revision: 2 });
    rejects(changed, decide, ctx("lead"), "INVALID_STATE");
    rejects(ready, { ...decide, evidence: "" }, ctx("lead"), "INVALID_INPUT");
    rejects(ready, decide, ctx("issuer"), "FORBIDDEN");
    const reason = "Test with fictional records and review with support.";
    const active = nextPractice(ready, { ...decide, evidence: reason }, ctx("lead"));
    expect(active).toMatchObject({ phase: "ACTIVE", amountCents: 27_000, reason, advice: { b: "Prefer the existing tool." } });
    rejects(active, quote, ctx("lead"), "INVALID_STATE");
    rejects(active, decide, ctx("lead"), "INVALID_STATE");
    expect(effectivePractice(active, ctx("a", { now: endsAt }))).toMatchObject({ phase: "EXPIRED", amountCents: 27_000 });
  });
});

describe("consent to a bounded trial", () => {
  it("requires every delegate to explicitly review the new terms, including the objector", () => {
    const first = respond(open(trial), "a", "YES");
    for (const choice of ["ABSTAIN", "NO", "BLOCK"] as const) {
      rejects(respond(first, "b", choice), decide, ctx("lead"), "INVALID_STATE");
    }
    const blocked = nextPractice(first, { kind: "RESPOND", choice: "BLOCK", evidence: "Last bus leaves at 17:45" }, ctx("b"));
    rejects(blocked, revise, ctx("a"), "FORBIDDEN");
    const changed = nextPractice(blocked, revise, ctx("lead"));
    expect(changed).toMatchObject({ revision: 2, decisions: {}, terms: revise.terms, phase: "OPEN" });
    expect(blocked.decisions).toEqual({ a: "YES", b: "BLOCK" });
    const renewed = respond(changed, "b", "YES");
    rejects(renewed, decide, ctx("lead"), "INVALID_STATE");
    const ready = respond(renewed, "a", "YES");
    expect(ready.phase).toBe("OPEN");
    const active = nextPractice(ready, decide, ctx("lead"));
    expect(active.phase).toBe("ACTIVE");
    rejects(active, revise, ctx("lead"), "INVALID_STATE");
    rejects(active, stop, ctx("b"), "FORBIDDEN");
    expect(nextPractice(active, stop, ctx("issuer")).phase).toBe("STOPPED");
    expect(effectivePractice(active, ctx("b", { now: endsAt }))).toMatchObject({ phase: "EXPIRED", fallback: "Keep pickup at 17:00" });
  });
});

describe("ballot comparison and recorded results", () => {
  const rules: PracticeRule[] = ["ALL_RESPOND", "MAJORITY", "NO_BLOCK"];
  const choices: (PracticeChoice | null)[] = ["YES", "NO", "ABSTAIN", null, "BLOCK"];

  it("matches the independent reference for all 9,375 five-seat comparisons without changing any reply", () => {
    const totals: Record<RuleOutcome, number> = { REVIEW: 0, MET: 0, UNMET: 0 };
    for (let n = 0; n < 5 ** 5; n++) {
      const seats = Object.freeze(Array.from({ length: 5 }, (_, i) => choices[Math.floor(n / 5 ** i) % choices.length]));
      const yes = seats.filter(x => x === "YES").length;
      const cast = seats.filter(x => x === "YES" || x === "NO").length;
      const neutral = seats.filter(x => x === "ABSTAIN").length;
      const block = seats.includes("BLOCK");
      const expected = [
        !seats.includes(null) && yes >= Math.floor(cast / 2) + 1,
        yes >= 3,
        !block && yes + neutral >= 4,
      ];
      for (const [index, rule] of rules.entries()) {
        const actual = previewRule(rule, seats);
        expect(actual).toBe(block && index !== 2 ? "REVIEW" : expected[index] ? "MET" : "UNMET");
        totals[actual]++;
      }
    }
    expect(totals).toEqual({ REVIEW: 4202, MET: 394, UNMET: 4779 });
    expect(previewRule("NO_BLOCK", [])).toBe("REVIEW");
  });

  it("counts one response per member, preserves incompatible blocks and never silently removes a seat", () => {
    const state = open({ method: "BALLOT", rule: "MAJORITY", eligibleIds: ["a", "b", "c"] });
    const two = respond(respond(state, "a", "YES"), "b", "YES");
    expect(previewRule("MAJORITY", ["YES", "YES", null])).toBe("MET");
    rejects(two, decide, ctx("lead"), "INVALID_STATE");
    const blocked = respond(two, "c", "BLOCK");
    rejects(blocked, decide, ctx("lead"), "INVALID_STATE");
    const departed = ctx("lead", { activeIds: ["lead", "a", "b"] });
    expect(effectivePractice(blocked, departed)).toMatchObject({ phase: "REVIEW", decisions: { c: "BLOCK" } });
    rejects(blocked, decide, departed, "INVALID_STATE");
    const ready = respond(blocked, "c", "NO");
    expect(Object.keys(ready.decisions)).toHaveLength(3);
    expect(nextPractice(ready, decide, ctx("lead")).phase).toBe("ACTIVE");
    const declined = nextPractice(respond(ready, "b", "NO"), decide, ctx("lead"));
    expect(declined.phase).toBe("DECLINED");
    rejects(declined, { kind: "RESPOND", choice: "YES", evidence: "Late vote" }, ctx("a"), "INVALID_STATE");
  });
});
