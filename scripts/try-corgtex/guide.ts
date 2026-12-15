import { asDate, euros, previousWork, type Peer, type Practice } from "./simulation";
import type { Plan } from "./plan";

// Only a real decision or claim counts. Opening a page or waiting out the
// clock should never complete a case. Consent includes checking the fallback.
export function guideFor(entry: Peer | Practice | Plan) {
  if ("done" in entry) return { done: entry.done, retry: false };
  if ("phase" in entry) return { done: !["OFFER", "COUNTER"].includes(entry.phase), retry: false };
  const { state, acted } = entry;
  const finished = state.phase === "EXPIRED" || state.phase === "STOPPED";
  return {
    done: acted && (state.method !== "CONSENT" || finished),
    retry: finished && !acted,
  };
}

// Only shared, current terms belong in the printable summary. A resolved peer
// conversation contributes no intermediate offers, declined hours or history.
export function handoffFor(entry: Peer | Practice | Plan) {
  if ("done" in entry) {
    if (!entry.update) return "Bee is choosing a room for Saturday. No plan yet.";
    return (entry.done ? "Bee completed the plan. " : "Bee is still working on the plan. ") + entry.update;
  }
  if ("phase" in entry) {
    return previousWork + (entry.phase === "ACCEPT"
      ? " Ari reviews the proposal on Friday 12 March, " + entry.slot + ". Action author · " + entry.by + "."
      : " No Friday review is confirmed.");
  }
  const { state } = entry;
  if (state.phase !== "ACTIVE") {
    const reason = state.phase === "EXPIRED" ? "Expired." : state.phase === "STOPPED"
      ? "Ended early." : state.phase === "DECLINED" ? "Declined." : "Unfilled.";
    return reason + " " + state.fallback;
  }
  const terms = state.method === "ADVICE" ? "Ari approved " + euros(state.amountCents!) + " once after Bee’s advice."
    : state.method === "SHIFT" ? state.ownerId + " covers Saturday 13 March, 09:00–12:00 UTC."
      : state.terms;
  return terms + " Authority ends " + asDate(state.endsAt) + ". " + state.fallback;
}
