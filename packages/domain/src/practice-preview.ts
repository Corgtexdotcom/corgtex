import type { PracticeChoice, PracticeContext, PracticeRule, PracticeState, PracticeStep, RuleOutcome } from "./practice-types";

// A non-binding comparison. Changing a rule never rewrites a response or changes the electorate.
export function previewRule(rule: PracticeRule, responses: readonly (PracticeChoice | null)[]): RuleOutcome {
  if (!responses.length) return "REVIEW";
  let yes = 0, no = 0, abstain = 0, block = 0, missing = 0;
  for (const response of responses) {
    switch (response) {
      case "YES": yes++; break;
      case "NO": no++; break;
      case "ABSTAIN": abstain++; break;
      case "BLOCK": block++; break;
      case null: missing++; break;
      default: return "REVIEW";
    }
  }
  if (block && rule !== "NO_BLOCK") return "REVIEW";
  switch (rule) {
    case "ALL_RESPOND": return !missing && yes > no ? "MET" : "UNMET";
    case "MAJORITY": return yes * 2 > responses.length ? "MET" : "UNMET";
    case "NO_BLOCK": return !block && 4 * (yes + abstain) >= 3 * responses.length ? "MET" : "UNMET";
    default: return "REVIEW";
  }
}

// Only a named lead can record a result. Every affected person must actually respond,
// even when a non-binding preview would already meet the numerical threshold.
export function practiceOutcome(state: PracticeState): RuleOutcome {
  const { method, eligibleIds, decisions, advice, rule } = state;
  if (!eligibleIds.length) return "REVIEW";
  if (method === "ADVICE") {
    return state.amountCents !== undefined && eligibleIds.every(id => Object.hasOwn(advice, id) && advice[id].trim())
      ? "MET" : "REVIEW";
  }
  const seats = eligibleIds.map(id => Object.hasOwn(decisions, id) ? decisions[id] : null);
  if (seats.includes(null)) return "REVIEW";
  if (method === "CONSENT") return seats.every(vote => vote === "YES") ? "MET" : "REVIEW";
  return method === "BALLOT" && rule ? previewRule(rule, seats) : "REVIEW";
}

// The server supplies the effective state and time. Repeat this check against fresh
// membership and the locked record when handling a command.
export function practiceActions(state: PracticeState, ctx: PracticeContext): PracticeStep["kind"][] {
  const { memberId, isAdmin, activeIds, now } = ctx;
  const actions: PracticeStep["kind"][] = [];
  if (!activeIds.includes(memberId) || !(Date.parse(now) < Date.parse(state.endsAt))) return actions;
  const lead = state.leadId === memberId;
  const eligible = state.eligibleIds.includes(memberId);
  if (state.phase === "OPEN") {
    switch (state.method) {
      case "SHIFT":
        if (eligible) {
          actions.push("CLAIM");
          if (!state.passed.includes(memberId)) actions.push("PASS");
        }
        break;
      case "ADVICE":
        if (lead) actions.push("QUOTE");
        if (eligible && state.amountCents !== undefined) actions.push("ADVISE");
        break;
      case "BALLOT":
      case "CONSENT":
        if (eligible) actions.push("RESPOND");
        if (lead && state.method === "CONSENT") actions.push("REVISE");
        break;
    }
    if (lead && practiceOutcome(state) !== "REVIEW") actions.push("DECIDE");
  }
  if (state.method === "SHIFT" && state.phase === "ACTIVE" && state.ownerId === memberId) actions.push("RELEASE");
  if ((lead || isAdmin) && ["OPEN", "ACTIVE", "REVIEW"].includes(state.phase)) actions.push("STOP");
  return actions;
}
