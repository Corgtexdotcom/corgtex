import type { PracticeRecord } from "@corgtex/domain";

// A replacement can change the scope without changing the price. Associate
// advice and the decision with the quote that preceded them in the ledger.
export function quoteHistory({ state, events }: PracticeRecord) {
  if (state.method !== "ADVICE" || state.amountCents === undefined) return;
  const byVersion = new Map<number, number>();
  let number = 0;
  let previous: number | undefined;
  let latest: { scope: string; samePrice: boolean } | undefined;
  for (const { version, step } of events) {
    if (step.kind === "QUOTE") {
      number++;
      latest = { scope: step.evidence, samePrice: previous === step.amountCents };
      previous = step.amountCents;
    }
    if (number && (step.kind === "QUOTE" || step.kind === "ADVISE" || step.kind === "DECIDE")) {
      byVersion.set(version, number);
    }
  }
  if (!latest || number !== state.revision || previous !== state.amountCents) return;
  return { ...latest, number, byVersion };
}
