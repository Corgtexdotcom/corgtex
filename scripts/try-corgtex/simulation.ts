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
    title: "Who can open the repair desk?",
    terms: "One volunteer for Saturday 13 March, 09:00–12:00 UTC. Just this shift.",
    source: "Workshop roster 3 lets Bee or Eli claim and release a session.",
    fallback: "The repair desk stays closed without a volunteer. The normal roster resumes after Saturday.",
  },
  ADVICE: {
    kind: "OPEN", method: "ADVICE", leadId, eligibleIds: ["Bee"], endsAt: "2027-04-08T09:00:00Z",
    title: "Can we try a scheduling tool?",
    terms: "One month, one payment of up to €300. No subscription or automatic renewal.",
    source: "Studio budget agreement 7 lets Ari decide after consulting Bee.",
    fallback: "Keep the team calendar. Any additional purchase needs a new decision.",
    ceilingCents: 30_000,
  },
  CONSENT: {
    kind: "OPEN", method: "CONSENT", leadId, eligibleIds: delegates, endsAt: "2027-04-05T09:00:00Z",
    title: "Could we collect orders later?",
    terms: "Move collection from 17:00 to 18:00 UTC for four weeks.",
    source: "Delivery agreement 4 requires fresh consent from Bee and Eli for each revision.",
    fallback: "Keep the regular 17:00 UTC collection. Any extension needs fresh consent.",
  },
  BALLOT: {
    kind: "OPEN", method: "BALLOT", leadId, eligibleIds: ["Bee", "Cleo", "Dara", "Eli", "Finn"],
    endsAt: "2027-04-08T09:00:00Z", rule: "NO_BLOCK",
    title: "Can we use the east room?",
    terms: "Try one tool-library lending day per month in the east room.",
    source: "Council charter 2 requires all five replies, at least 75% yes or abstain, and no blocks.",
    fallback: "Keep the current lending desk while the council considers an accessible location.",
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
    reply("Eli", "BLOCK", "The last accessible bus leaves at 17:45 UTC. Some members cannot collect at 18:00.");
  }
  if (method === "BALLOT") {
    reply("Bee", "YES", "There is space in the east room.");
    reply("Cleo", "YES", "The extra day would help members.");
    reply("Dara", "YES", "We could reuse the existing catalogue.");
    reply("Eli", "BLOCK", "The east room has no step-free entrance.");
    reply("Finn", "ABSTAIN", "I have no preference between the rooms.");
  }
  return result;
}

// A simplified two-person illustration. Real acceptance and publication require the database.
export type PeerPhase = "OFFER" | "COUNTER" | "ACCEPT" | "DECLINE" | "WITHDRAW";
export type Peer = { phase: PeerPhase; slot: string; by: Person; entries: Entry[] };
export const previousWork = "Wednesday 10 March, 10:00–12:00 UTC. Ari hands the draft to the review team.";
export const firstSlot = "10:00–12:00 UTC";
export const nextSlot = "12:00–14:00 UTC";

export function offer(): Peer {
  return { phase: "OFFER", slot: firstSlot, by: "Ari",
    entries: [{ by: "Ari", title: "Offered to help", detail: "Review the library proposal on Friday, " + firstSlot + "." }] };
}

export function peerReply(peer: Peer, by: Person, phase: Exclude<PeerPhase, "OFFER">): Peer {
  if (by === "Eli" || (phase === "WITHDRAW") !== (peer.by === by)
    || !["OFFER", "COUNTER"].includes(peer.phase)) throw new Error("Only the current participants may respond.");
  const slot = phase === "COUNTER" ? peer.slot === firstSlot ? nextSlot : firstSlot : peer.slot;
  const title = { WITHDRAW: "Withdrew the offer", COUNTER: "Suggested new hours", ACCEPT: "Agreed", DECLINE: "Declined" }[phase];
  return { phase, slot, by, entries: [...peer.entries, { by, title, detail: "Friday, " + slot + "." }] };
}
