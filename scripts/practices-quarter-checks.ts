// Independent calendar expectations, separate from the product's decision rules.
import assert from "node:assert/strict";
import type { PracticePhase, PracticeSearchResult } from "@corgtex/domain";

export const days = 90;
export const instant = (day: number) => new Date(Date.UTC(2027, 0, day, 9)).toISOString();
export type Schedule = {
  caseId: string;
  fallback: string;
  changes: [day: number, phase: PracticePhase, owner?: string][];
};

export function checkDirectory(day: number, plans: Schedule[], result: PracticeSearchResult) {
  assert.equal(result.now, instant(day), "clock");
  assert.equal(result.hasMore, false, "unexpected pagination");
  const expected = plans.flatMap(plan => {
    const change = plan.changes.filter(([start]) => start <= day).at(-1);
    return change ? [{ ...plan, phase: change[1], owner: change[2] ?? null }] : [];
  });
  assert.equal(result.total, expected.length, "directory count");
  assert.equal(result.items.length, expected.length, "visible record count");
  assert.equal(result.activeTotal, expected.filter(p => p.phase === "ACTIVE").length, "active count");
  assert.doesNotMatch(JSON.stringify(result.items), /@example\.test|"(requestId|eligibleIds|decisions|advice|threadId)":/, "private fields");
  for (const plan of expected) {
    const item = result.items.find(row => row.caseId === plan.caseId);
    assert.ok(item, "missing record");
    assert.equal(item.phase, plan.phase, "phase");
    assert.equal(item.applies, plan.phase === "ACTIVE" ? "TERMS" : "FALLBACK", "operative terms");
    assert.equal(item.fallback, plan.fallback, "fallback text");
    assert.equal(item.owner, plan.owner, "shift ownership");
  }
}
