import { createTranslator } from "next-intl";
import { quoteHistory } from "@/lib/practice-quote";
import { shiftTiming } from "@/lib/practice-timing";
import type { PracticeBoard, PracticeRecord } from "@corgtex/domain";
import { practiceOutcome } from "@corgtex/domain/practice-preview";
import en from "@/messages/en.json";
import es from "@/messages/es.json";

// Keep member-entered content on its own line. Pasted line breaks and direction
// overrides must not be able to impersonate the next status or history entry.
function line(value: string) {
  return value.replace(/[\p{Cc}\p{Zl}\p{Zp}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu, " ").trim();
}

function participantName(name?: string) {
  // The app directory can add an email suffix for duplicate display names,
  // or fall back to a bare address. Neither belongs in the portable directory.
  const label = line(name ?? "").replace(/\s+\([^()]*@[^()]*\)$/u, "");
  return label.includes("@") ? "" : label;
}

export function practiceFile(
  board: PracticeBoard, record: PracticeRecord, url: string, locale: "en" | "es", format: "txt" | "json",
) {
  const messages = locale === "es" ? es.practices : en.practices;
  const t = createTranslator({ locale, messages, timeZone: "UTC" });
  const { caseId, version, state, events, activeIds } = record;
  const { phase, method, eligibleIds, leadId, issuerId, rule } = state;
  const people = new Set([issuerId, leadId, ...eligibleIds]);
  for (const event of events) if (event.step.kind !== "EXPIRE") people.add(event.actorId);
  const active = new Set(activeIds);
  const directory = new Map(board.members.map(({ id, name }) => [id, name]));
  const participants = Array.from(people, id => ({
    id, name: participantName(directory.get(id)) || null, available: active.has(id),
  }));
  const ruleDescription = rule ? t(`ruleText.${rule}`) : null;
  const methodDescription = t(`descriptionByMethod.${method}`);

  if (format === "json") {
    // Deliberately omit viewer identity, board.members and record.activeIds.
    // Original user-entered fields are preserved as data, including line breaks.
    return JSON.stringify({
      schemaVersion: 1, asOf: board.now, locale, url, caseId, version,
      applies: phase === "ACTIVE" ? "TERMS" : "FALLBACK",
      methodDescription, ruleDescription, participants, state, events,
    }, null, 2) + "\n";
  }

  // Ordinals keep same-name, former and unnamed members distinguishable even
  // when no directory address can be used. The JSON representation has IDs.
  const names = new Map(participants.map(({ id, name, available }, i) => [
    id, "[" + (i + 1) + "] " + (name ?? t("unknown")) + (available ? "" : " · " + t("unavailable")),
  ]));
  const person = (id: string) => names.get(id) ?? t("unknown");
  const money = new Intl.NumberFormat(locale, { currency: "EUR", style: "currency" });
  const cost = (amount?: number) => amount === undefined ? t("noQuote") : money.format(amount / 100);
  const lead = person(leadId);
  const replies = method === "ADVICE" ? state.advice : state.decisions;
  const missing = eligibleIds.filter(id => !Object.hasOwn(replies, id)).length;
  function next() {
    if (phase !== "OPEN") return t(`next.${phase}`);
    if (method === "SHIFT") return t("next.volunteer");
    if (method === "ADVICE" && state.amountCents === undefined) return t("next.quote", { lead });
    if (missing) return t("next.wait", { count: missing });
    if (practiceOutcome(state) === "REVIEW") return method === "CONSENT" ? t("next.revise", { lead }) : t("next.block");
    return t("next.decide", { lead });
  }

  const timing = shiftTiming(record);
  const lines = [
    "Corgtex · " + t("title") + " · " + t(`method.${method}`),
    line(state.title),
    t("recordLink") + " · " + url,
    t("checkedAt") + " · " + board.now + " (UTC)",
    t("printNote"),
    t("downloadHint"),
    "",
    t("recordStatus") + " · " + t(`phase.${phase}`),
    t("recordVersion") + " " + version + " · " + t("revision", { number: state.revision }),
    ...(timing.stoppedAt ? [t("endedAt") + " · " + timing.stoppedAt + " (UTC)"] : []),
    t(timing.deadlineLabel) + " · " + state.endsAt + " (UTC)",
    t(phase === "ACTIVE" ? "now" : phase === "OPEN" ? "proposed" : "previousTerms") + " · " + line(state.terms),
    t(phase === "ACTIVE" ? "after" : "fallbackNow") + " · " + line(state.fallback),
    t("nextLabel") + " · " + next(),
    "",
    t("source") + " · " + line(state.source),
    t("issuer") + " · " + person(issuerId) + " · " + state.openedAt,
    t("lead") + " · " + lead,
    methodDescription,
  ];
  if (state.reason) lines.push(t(method === "ADVICE" && phase === "REVIEW" ? "pastDecision" : "reason") + " · " + line(state.reason));
  const quotes = quoteHistory(record);
  if (method === "SHIFT" && !timing.closed) lines.push(t("holder") + " · " + (state.ownerId ? person(state.ownerId) : t("noOwner")));
  if (method === "ADVICE") lines.push(t("quoteLimit") + " · " + cost(state.amountCents) + " / " + cost(state.ceilingCents));
  if (quotes) {
    lines.push(t("quoteNumber", { number: quotes.number }) + " · " + line(quotes.scope));
    if (quotes.number > 1) lines.push(t(quotes.samePrice ? "samePrice" : "newPrice"));
  }
  if (rule && ruleDescription) {
    lines.push(t("bindingRule") + " · " + t(`rule.${rule}`), ruleDescription);
    const choices = ["YES", "NO", "ABSTAIN", "BLOCK"] as const;
    const counts = choices.map(choice => t(`choice.${choice}`) + " " + eligibleIds.filter(id => state.decisions[id] === choice).length);
    lines.push([...counts, t("missing") + " " + missing].join(" · "));
  }
  lines.push("", t(`participants.${method}`) + " (" + eligibleIds.length + ")");
  for (const id of eligibleIds) {
    const choice = state.decisions[id];
    const response = method === "SHIFT"
      ? state.ownerId === id ? t("holder") : state.passed.includes(id) ? t("passed") : t("noClaim")
      : method === "ADVICE" ? state.advice[id] ?? t("noAdvice") : choice ? t(`choice.${choice}`) : t("missing");
    lines.push(person(id) + " · " + line(response));
  }

  lines.push("", t("history") + " (" + events.length + ")");
  for (const { version: v, at, actorId, step } of events) {
    const who = step.kind === "EXPIRE" ? t("automatic") : person(actorId);
    const number = quotes?.byVersion.get(v);
    const label = number ? " · " + t("quoteNumber", { number }) : "";
    lines.push(v + " · " + at + " · " + who + " · " + t(`event.${step.kind}`) + label);
    if ("terms" in step) lines.push("  " + line(step.terms));
    if (step.kind === "QUOTE") lines.push("  " + cost(step.amountCents));
    if (step.kind === "RESPOND") lines.push("  " + t(`choice.${step.choice}`));
    if ("evidence" in step) lines.push("  " + line(step.evidence));
  }
  return lines.join("\n") + "\n";
}
