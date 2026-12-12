import { invariant } from "./errors";
import { practiceActions, practiceOutcome } from "./practice-preview";
import type { PracticeContext, PracticePhase, PracticeState, PracticeStep } from "./practice-types";

function validCents(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0;
}

function openPractice(step: Extract<PracticeStep, { kind: "OPEN" }>, ctx: PracticeContext): PracticeState {
  invariant(ctx.isAdmin, 403, "FORBIDDEN", "An administrator must record the source of authority.");
  const { kind: _, ...setup } = step;
  const { method, eligibleIds, leadId, ceilingCents, rule } = setup;
  invariant([setup.title, setup.source, setup.terms, setup.fallback].every(text => text.trim()),
    400, "INVALID_INPUT", "Include a title, terms, the source of authority and a fallback.");
  invariant(Date.parse(step.endsAt) > Date.parse(ctx.now), 400, "INVALID_INPUT", "Choose a future expiry.");
  invariant(eligibleIds.length && new Set(eligibleIds).size === eligibleIds.length,
    400, "INVALID_INPUT", "Name each eligible member once.");
  const active = new Set(ctx.activeIds);
  invariant(active.has(leadId) && eligibleIds.every(id => active.has(id)),
    403, "FORBIDDEN", "The lead and all participants must be active members.");
  invariant(method !== "ADVICE" || !eligibleIds.includes(leadId),
    400, "INVALID_INPUT", "The decision maker cannot be their own adviser.");
  invariant(method === "ADVICE" ? validCents(ceilingCents) : ceilingCents === undefined,
    400, "INVALID_INPUT", "A one-time ceiling in cents is required only for advice.");
  invariant(method === "BALLOT" ? rule && ["ALL_RESPOND", "MAJORITY", "NO_BLOCK"].includes(rule) : rule === undefined,
    400, "INVALID_INPUT", "Choose a rule for ballots only.");
  return {
    ...setup, eligibleIds: [...eligibleIds], issuerId: ctx.memberId, openedAt: ctx.now,
    revision: 1, phase: "OPEN", decisions: {}, advice: {}, passed: [],
  };
}

function withoutOwner(state: PracticeState, phase: PracticePhase): PracticeState {
  const { ownerId: _, ...rest } = state;
  return { ...rest, phase };
}

// The fallback takes effect at the boundary, regardless of whether a worker has run.
// activeIds is scoped to members who retain the authority recorded at opening.
export function effectivePractice(state: PracticeState, ctx: PracticeContext): PracticeState {
  if (["STOPPED", "DECLINED", "EXPIRED"].includes(state.phase)) return state;
  const now = Date.parse(ctx.now);
  if (now >= Date.parse(state.endsAt)) return withoutOwner(state, "EXPIRED");
  const active = new Set(ctx.activeIds);
  if (!(now >= Date.parse(state.openedAt) && now < Date.parse(state.endsAt)) || !active.has(state.leadId)) {
    return withoutOwner(state, "REVIEW");
  }
  if (state.method === "SHIFT") {
    if (!state.eligibleIds.some(id => active.has(id))) return withoutOwner(state, "REVIEW");
    if (state.phase === "ACTIVE" && (!state.ownerId || !active.has(state.ownerId))) return withoutOwner(state, "OPEN");
  } else if (!state.eligibleIds.every(id => active.has(id))) {
    // Losing a seat cannot reduce a quorum or remove an objection.
    return withoutOwner(state, "REVIEW");
  }
  return state;
}

export function nextPractice(previous: PracticeState | null, step: PracticeStep, ctx: PracticeContext): PracticeState {
  const { memberId } = ctx;
  invariant(ctx.activeIds.includes(memberId), 403, "FORBIDDEN", "Active membership required.");
  if (step.kind === "OPEN") {
    invariant(!previous, 409, "INVALID_STATE", "This record already exists.");
    return openPractice(step, ctx);
  }
  invariant(previous, 409, "INVALID_STATE", "Open the record before responding.");
  const state = effectivePractice(previous, ctx);
  const lead = state.leadId === memberId;
  const eligible = state.eligibleIds.includes(memberId);
  const roles = {
    CLAIM: eligible, PASS: eligible, RELEASE: state.ownerId === memberId,
    QUOTE: lead, ADVISE: eligible, RESPOND: eligible, REVISE: lead,
    DECIDE: lead, STOP: lead || ctx.isAdmin,
  };
  invariant(roles[step.kind], 403, "FORBIDDEN", "You cannot perform this step.");
  invariant(practiceActions(state, ctx).includes(step.kind),
    409, "INVALID_STATE", "This step is unavailable. Check the latest status and responses.");
  if ("evidence" in step) {
    invariant(step.evidence.trim(), 400, "INVALID_INPUT", "Provide evidence or a reason.");
  }

  switch (step.kind) {
    case "CLAIM":
      return { ...state, phase: "ACTIVE", ownerId: memberId, passed: state.passed.filter(id => id !== memberId) };
    case "PASS":
      return { ...state, passed: [...state.passed, memberId] };
    case "RELEASE":
      return withoutOwner(state, "OPEN");
    case "QUOTE":
      invariant(validCents(step.amountCents), 400, "INVALID_INPUT", "Use a nonnegative amount in whole cents.");
      invariant(step.recurring === false && validCents(state.ceilingCents) && step.amountCents <= state.ceilingCents,
        400, "OUT_OF_SCOPE", "Only a one-time cost within the recorded limit is permitted.");
      // A new quotation can change the scope even when the price stays the same.
      return { ...state, amountCents: step.amountCents, advice: {}, revision: state.revision + Number(state.amountCents !== undefined) };
    case "ADVISE":
      return { ...state, advice: { ...state.advice, [memberId]: step.evidence.trim() } };
    case "RESPOND":
      return { ...state, decisions: { ...state.decisions, [memberId]: step.choice } };
    case "REVISE":
      invariant(step.terms.trim() && step.terms.trim() !== state.terms.trim(),
        400, "INVALID_INPUT", "Provide revised terms.");
      return { ...state, terms: step.terms.trim(), revision: state.revision + 1, decisions: {} };
    case "DECIDE":
      return { ...state, phase: practiceOutcome(state) === "MET" ? "ACTIVE" : "DECLINED", reason: step.evidence.trim() };
    case "STOP":
      return { ...withoutOwner(state, "STOPPED"), reason: step.evidence.trim() };
  }
}
