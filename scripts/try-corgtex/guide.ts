import { asDate, euros, previousWork, type Peer, type Practice } from "./simulation";

type Guide = { done: boolean; text: string; retry?: boolean };
const next = (text: string): Guide => ({ done: false, text });
const complete = (text: string): Guide => ({ done: true, text });

export function guideFor(entry: Peer | Practice, teamOnly = false): Guide {
  if ("phase" in entry) {
    if (entry.phase === "OFFER" || entry.phase === "COUNTER") {
      if (teamOnly) return next("Check the shared work. Return to Ari or Bee to decide about Friday.");
      return next(entry.phase === "OFFER"
        ? "Decide whether to add a Friday review. Try suggesting noon, or answer the offer as it stands."
        : "The new hours are still a proposal. Take the other person’s seat to accept, decline or suggest a change.");
    }
    return complete(entry.phase === "ACCEPT"
      ? "The team can count on both days. Earlier offers stay private."
      : "Wednesday stays on the calendar. Nobody has a new Friday duty.");
  }

  const { state, acted } = entry;
  const active = state.phase === "ACTIVE";
  const finished = state.phase === "EXPIRED" || state.phase === "STOPPED";
  if (finished) {
    const ended = state.phase === "EXPIRED" ? "Time ran out." : "The lead ended this early.";
    if (!acted) return { ...next(ended + " The fallback applies. Reset the case for another try."), retry: true };
    return complete(ended + " " + state.fallback);
  }
  switch (state.method) {
    case "SHIFT":
      if (active) return complete(state.ownerId + " covers Saturday only. The volunteer can still release the shift.");
      if (acted) return complete("The shift was released. The desk stays closed unless someone else steps up.");
      return next(state.passed.length
        ? "Passing assigned nobody. Take the shift as a volunteer to fill the gap."
        : "Find a volunteer for Saturday. Try passing as Bee, then take the shift as Eli.");
    case "ADVICE":
      if (active) return complete("Ari approved " + euros(state.amountCents!) + " once after Bee’s advice. No money moved.");
      if (state.amountCents === undefined) return next("Test the €300 limit, then submit a one-time quote within budget.");
      return next(state.advice.Bee ? "Bee’s advice is in. Ari can now decide on this quote."
        : "The quote is within budget. Bee needs to advise before Ari decides.");
    case "CONSENT":
      if (active) return next("The new hours apply for four weeks. Jump to expiry or end early to check what happens afterward.");
      if (state.revision === 1) return next("Make the later collection accessible. As Ari, propose a window that starts before the bus leaves.");
      return next(state.eligibleIds.every(id => state.decisions[id])
        ? "Both replies are in. Start the trial as Ari, then test its end."
        : "The hours changed. Collect a new response from each delegate before Ari starts the trial.");
    case "BALLOT":
      if (active) return complete("Eli changed the vote after access improved. The council approved the room under the original rule.");
      if (state.phase === "DECLINED") return complete("The block stood. The council will keep its existing lending desk.");
      return next(state.decisions.Eli === "BLOCK"
        ? "Try a different rule in the preview. Then record the result as Ari using the council’s adopted rule."
        : "Eli has changed the vote. Record the outcome as Ari under the original rule.");
  }
}

// Only shared, current terms belong in the printable summary. A resolved peer
// conversation contributes no intermediate offers, declined hours or history.
export function handoffFor(entry: Peer | Practice) {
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
