import { effectivePractice, nextPractice } from "../../packages/domain/src/practice-rules";
import type {
  PracticeChoice, PracticeContext, PracticeMethod, PracticePhase, PracticeState, PracticeStep,
} from "../../packages/domain/src/practice-types";

export type Person = "Ari" | "Bee" | "Eli";
export const seats: Person[] = ["Ari", "Bee", "Eli"];
const participants = [...seats, "Cleo", "Dara", "Finn", "Teo"];
const delegates = ["Bee", "Eli"];
const leadId = "Ari";
const start = "2027-03-08T09:00:00Z";

export type Entry = { by: string; title: string; detail: string };
export type Practice = {
  state: PracticeState;
  now: string;
  entries: Entry[];
  // Keep the result of the exercise when the clock moves beyond a decision.
  // Ending a case before a decision or a claim doesn't establish either one.
  acted: boolean;
};

export const labels: Record<PracticePhase, string> = {
  OPEN: "Open", REVIEW: "Review", ACTIVE: "In effect", EXPIRED: "Expired",
  STOPPED: "Ended early", DECLINED: "Declined",
};
export const choiceNames: Record<PracticeChoice, string> = {
  YES: "Yes", NO: "No", ABSTAIN: "Abstain", BLOCK: "Block",
};

export function context(person: string, now: string): PracticeContext {
  return { memberId: person, activeIds: participants, isAdmin: person === "Teo", now };
}

export function euros(cents: number) {
  return Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR",
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2 }).format(cents / 100);
}

export function asDate(iso: string) {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric", month: "short", year: "numeric", timeZone: "UTC", hour: "2-digit", minute: "2-digit",
  }).format(new Date(iso)) + " UTC";
}

const setups: Record<PracticeMethod, Extract<PracticeStep, { kind: "OPEN" }>> = {
  SHIFT: {
    kind: "OPEN", method: "SHIFT", leadId, eligibleIds: delegates, endsAt: "2027-03-13T12:00:00Z",
    title: "Who can cover Northstar’s launch?",
    terms: "Cover Northstar’s support queue on Saturday 13 March, 09:00–12:00 UTC.",
    source: "The support rota lets Bee or Eli claim this shift. Only the person who takes it can release it.",
    fallback: "Standard weekday support applies outside this shift.",
  },
  ADVICE: {
    kind: "OPEN", method: "ADVICE", leadId, eligibleIds: ["Bee"], endsAt: "2027-04-08T09:00:00Z",
    title: "Can we trial a shift scheduler?",
    terms: "One month, one payment of up to €300. No subscription or automatic renewal.",
    source: "The operations budget lets Ari approve the trial after consulting Bee.",
    fallback: "Keep the team calendar. Any additional purchase needs a new decision.",
    ceilingCents: 30_000,
  },
  CONSENT: {
    kind: "OPEN", method: "CONSENT", leadId, eligibleIds: delegates, endsAt: "2027-04-05T09:00:00Z",
    title: "Can we extend client support?",
    terms: "Extend Northstar’s weekday support from 17:00 to 18:00 UTC for four weeks.",
    source: "The support agreement requires Bee and Eli to consent to each revision.",
    fallback: "Keep the regular 17:00 UTC cutoff for support. Any extension needs fresh consent.",
  },
  BALLOT: {
    kind: "OPEN", method: "BALLOT", leadId, eligibleIds: ["Bee", "Cleo", "Dara", "Eli", "Finn"],
    endsAt: "2027-04-08T09:00:00Z", rule: "NO_BLOCK",
    title: "Can we roll out Northstar’s new CRM?",
    terms: "Roll out the new CRM to Northstar’s sales team for a one-month pilot.",
    source: "The launch team requires all five replies, at least 75% yes or abstain, and no blocks.",
    fallback: "Outside the pilot, Northstar’s sales team uses the current CRM.",
  },
};

export type Move = Exclude<PracticeStep, { kind: "OPEN" }> | { kind: "ADVANCE" };

function log(step: Move, by: string, state: PracticeState): Entry {
  switch (step.kind) {
    case "PASS": return { by, title: "Passed", detail: "No duty assigned." };
    case "CLAIM": return { by, title: "Took the shift", detail: state.terms };
    case "RELEASE": return { by, title: "Released the shift", detail: "The shift is open again." };
    case "ADVANCE": return { by: "Clock", title: "Authority expired", detail: asDate(state.endsAt) };
    case "QUOTE": return { by, title: "Quoted " + euros(step.amountCents), detail: step.evidence };
    case "ADVISE": return { by, title: "Gave advice", detail: step.evidence };
    case "RESPOND": return { by, title: choiceNames[step.choice] + " · Revision " + state.revision, detail: step.evidence };
    case "REVISE": return { by, title: "Revised the terms", detail: step.evidence + " " + step.terms };
    case "DECIDE": return { by, title: state.phase === "ACTIVE" ? "Approved" : "Declined", detail: step.evidence };
    case "STOP": return { by, title: "Ended early", detail: step.evidence };
  }
}

// Use the same rules as the server. Each case has an independent, fictional clock.
export function applyMove(practice: Practice, by: string, step: Move): Practice {
  const { state: previous, entries } = practice;
  const now = step.kind === "ADVANCE" ? previous.endsAt : practice.now;
  const ctx = context(by, now);
  const state = step.kind === "ADVANCE" ? effectivePractice(previous, ctx) : nextPractice(previous, step, ctx);
  const acted = practice.acted || step.kind === "CLAIM" || step.kind === "DECIDE";
  return { state, now, entries: [...entries, log(step, by, state)], acted };
}

export function openCase(method: PracticeMethod): Practice {
  const setup = setups[method];
  const state = nextPractice(null, setup, context("Teo", start));
  let result = { state, now: start, acted: false, entries: [
    { by: state.issuerId, title: "Recorded authority", detail: state.terms },
  ] };
  function reply(by: string, choice: PracticeChoice, evidence: string) {
    result = applyMove(result, by, { kind: "RESPOND", choice, evidence });
  }
  if (method === "CONSENT") {
    reply("Eli", "BLOCK", "My shift ends at 17:45 UTC. We need someone to take over before then.");
  }
  if (method === "BALLOT") {
    reply("Bee", "YES", "The sales team has completed training.");
    reply("Cleo", "YES", "The import test passed.");
    reply("Dara", "YES", "Support has the launch checklist.");
    reply("Eli", "BLOCK", "The data export is missing account IDs. Northstar needs them for billing.");
    reply("Finn", "ABSTAIN", "I haven’t tested the new CRM.");
  }
  return result;
}

// A simplified two-person illustration. Real acceptance and publication require the database.
export type PeerPhase = "OFFER" | "COUNTER" | "ACCEPT" | "DECLINE" | "WITHDRAW";
export type Peer = { phase: PeerPhase; terms: string; by: Person; entries: Entry[] };
export const previousWork = "Wednesday 10 March, 10:00–12:00 UTC. Ari hands the draft to the review team.";
export const firstSlot = "10:00–12:00 UTC";
export const nextSlot = "12:00–14:00 UTC";

export function offer(): Peer {
  const terms = "Review the Northstar proposal on Friday, " + firstSlot + ".";
  return { phase: "OFFER", terms, by: "Ari", entries: [{ by: "Ari", title: "Proposed review", detail: terms }] };
}

export function peerReply(peer: Peer, by: Person, phase: Exclude<PeerPhase, "OFFER">, proposal?: string): Peer {
  if (by === "Eli" || (phase === "WITHDRAW") !== (peer.by === by)
    || !["OFFER", "COUNTER"].includes(peer.phase)) throw new Error("Only the current participants may respond.");
  // Preserve the proposal verbatim. A custom answer may change the day, scope or format.
  const terms = phase === "COUNTER" ? proposal?.trim() : peer.terms;
  if (!terms || terms.length > 2000) throw new Error("Enter a proposal of up to 2,000 characters.");
  const title = { WITHDRAW: "Withdrew the offer", COUNTER: "Proposed a change", ACCEPT: "Agreed", DECLINE: "Declined" }[phase];
  return { phase, terms, by, entries: [...peer.entries, { by, title, detail: terms }] };
}
