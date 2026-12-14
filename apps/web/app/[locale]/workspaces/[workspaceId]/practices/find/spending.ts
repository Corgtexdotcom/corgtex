import type { PracticeSearchItem, PracticeSearchResult } from "@corgtex/domain";

export type SpendingCheck = { caseId: string; raw: string; verified: boolean };

// The search revision includes the workspace, reader and effective authority.
// Never carry a proposed amount across an identity change, expiry or new quote.
export function sameSpendingRecord(before: string | undefined, fresh: PracticeSearchResult, caseId: string) {
  return before === fresh.revision && fresh.items.some(item => item.caseId === caseId && item.method === "ADVICE");
}

function cents(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0;
}

// Compare only a single one-time quote. A ceiling is never a remaining balance.
// The result describes a record and cannot authorize a purchase.
export function spendingStatus(item: PracticeSearchItem, proposed: number) {
  const { phase, applies, ceilingCents, amountCents } = item;
  if (item.method !== "ADVICE" || !cents(proposed) || !cents(ceilingCents)
    || (amountCents !== undefined && (!cents(amountCents) || amountCents > ceilingCents))
    || (applies !== (phase === "ACTIVE" ? "TERMS" : "FALLBACK"))) return "unknown";
  if (phase !== "ACTIVE" && phase !== "OPEN") return "inactive";
  if (!item.lead || (phase === "ACTIVE" && amountCents === undefined)) return "unknown";
  if (proposed > ceilingCents) return "over";
  if (phase === "ACTIVE") return proposed === amountCents ? "recorded" : "different";
  if (amountCents === undefined) return "quote";
  if (proposed !== amountCents) return "requote";
  if (item.signal === "DECIDE") return "decide";
  if (item.signal === "ADVISE") return "advise";
  // The search summary does not include other members’ replies.
  return "pending";
}
