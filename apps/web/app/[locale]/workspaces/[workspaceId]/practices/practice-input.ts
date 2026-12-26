import type { PracticeChoice, PracticeMethod, PracticeRecord, PracticeRule, PracticeStep } from "@corgtex/domain";

export const methods = ["SHIFT", "ADVICE", "CONSENT", "BALLOT"] as const satisfies PracticeMethod[];
export const choices = ["YES", "NO", "ABSTAIN", "BLOCK"] as const satisfies PracticeChoice[];
export const rules = ["ALL_RESPOND", "MAJORITY", "NO_BLOCK"] as const satisfies PracticeRule[];

// Keep a draft through peer replies only. Revised terms and newer responses
// by the same person invalidate it, even when the wording or choice repeats.
export function responseDraftKey(record: PracticeRecord, memberId: string) {
  const { caseId, state, activeIds, events } = record;
  if ((state.method !== "BALLOT" && state.method !== "CONSENT") || state.phase !== "OPEN"
    || !activeIds.includes(memberId) || !state.eligibleIds.includes(memberId)) return null;
  let lastResponse = 0;
  for (const event of events) {
    if (event.actorId === memberId && event.step.kind === "RESPOND") lastResponse = event.version;
  }
  return JSON.stringify([caseId, memberId, state.revision, lastResponse]);
}

// Convert the decimal string without rounding, including at boundaries such as €1.005.
export function euroCents(raw: string): number | null {
  const match = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(raw.trim());
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return cents <= 1_000_000_000 ? cents : null;
}

function value(data: FormData, key: string) {
  const text = data.get(key);
  return typeof text === "string" ? text.trim() : "";
}

function choice<T extends string>(data: FormData, key: string, values: readonly T[]): T | undefined {
  const selected = value(data, key);
  return values.find(item => item === selected);
}

export function readStep(kind: PracticeStep["kind"], data: FormData): PracticeStep | null {
  const evidence = value(data, "evidence");
  switch (kind) {
    case "OPEN": {
      const method = choice(data, "method", methods);
      const local = value(data, "endsAt");
      if (!method || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(local)) return null;
      const endsAt = local + ":00.000Z";
      if (!Number.isFinite(Date.parse(endsAt)) || new Date(endsAt).toISOString() !== endsAt) return null;
      const eligibleIds = data.getAll("eligibleIds").map(String);
      const leadId = value(data, "leadId");
      if (!eligibleIds.length || eligibleIds.length > 500 || (method === "ADVICE" && eligibleIds.includes(leadId))) return null;
      const ceilingCents = euroCents(value(data, "ceiling"));
      const rule = choice(data, "rule", rules);
      if ((method === "ADVICE" && ceilingCents === null) || (method === "BALLOT" && !rule)) return null;
      return {
        kind, method, leadId, eligibleIds, endsAt,
        title: value(data, "title"), terms: value(data, "terms"),
        source: value(data, "source"), fallback: value(data, "fallback"),
        ...(method === "ADVICE" && ceilingCents !== null ? { ceilingCents } : {}),
        ...(method === "BALLOT" ? { rule } : {}),
      };
    }
    case "QUOTE": {
      const amountCents = euroCents(value(data, "amount"));
      return amountCents === null ? null : { kind, amountCents, recurring: data.has("recurring"), evidence };
    }
    case "RESPOND": {
      const selected = choice(data, "choice", choices);
      return selected ? { kind, choice: selected, evidence } : null;
    }
    case "REVISE":
      return { kind, terms: value(data, "terms"), evidence };
    case "CLAIM":
    case "PASS":
    case "RELEASE":
      return { kind };
    default:
      return { kind, evidence };
  }
}
