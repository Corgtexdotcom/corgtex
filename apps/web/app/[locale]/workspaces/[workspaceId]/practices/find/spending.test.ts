import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PracticeSearchItem, PracticeSearchResult } from "@corgtex/domain";
import en from "@/messages/en.json";
import es from "@/messages/es.json";
import { Spending } from "./SpendingPanel";
import { sameSpendingRecord, spendingStatus } from "./spending";

const advice: PracticeSearchItem = {
  title: "Scheduling tool", caseId: "calendar", version: 1, phase: "OPEN", method: "ADVICE",
  applies: "FALLBACK", lead: "Bee", owner: null, ceilingCents: 30000, signal: null,
  terms: "One month", fallback: "Keep the calendar", source: "Budget agreement 7", endsAt: "2027-04-02T12:00:00.000Z",
};
const quoted = { ...advice, amountCents: 27000 };
const active: PracticeSearchItem = { ...quoted, applies: "TERMS", phase: "ACTIVE" };

describe("comparing a one-time cost to one practice", () => {
  it("does not mistake a limit, a quote or advice for a decision", () => {
    expect(spendingStatus(advice, 30001)).toBe("over");
    expect(spendingStatus(advice, 30000)).toBe("quote");
    expect(spendingStatus(quoted, 27000)).toBe("pending");
    expect(spendingStatus({ ...quoted, signal: "ADVISE" }, 27000)).toBe("advise");
    expect(spendingStatus({ ...quoted, signal: "DECIDE" }, 27000)).toBe("decide");
    expect(spendingStatus({ ...quoted, signal: "DECIDE" }, 26999)).toBe("requote");
  });

  it("only matches the exact amount of the active decision, including a zero quote", () => {
    expect(spendingStatus(active, 27000)).toBe("recorded");
    expect(spendingStatus(active, 26999)).toBe("different");
    expect(spendingStatus(active, 30000)).toBe("different");
    expect(spendingStatus(active, 30001)).toBe("over");
    expect(spendingStatus({ ...active, ceilingCents: 0, amountCents: 0 }, 0)).toBe("recorded");
  });

  it.each(["EXPIRED", "STOPPED", "REVIEW", "DECLINED"] as const)("uses the fallback for %s, even at the exact quoted amount", phase => {
    expect(spendingStatus({ ...quoted, phase }, 27000)).toBe("inactive");
  });

  it("withholds a match on incomplete or inconsistent amounts, missing authority or another method", () => {
    for (const patch of [
      { lead: null }, { applies: "FALLBACK" as const }, { method: "SHIFT" as const }, { ceilingCents: undefined },
      { amountCents: undefined }, { amountCents: -1 }, { amountCents: 2.5 }, { amountCents: 31000 },
    ]) expect(spendingStatus({ ...active, ...patch }, 27000)).toBe("unknown");
    for (const cost of [-1, 0.25, NaN, Infinity]) expect(spendingStatus(active, cost)).toBe("unknown");
  });

  it("drops the check when the viewer, effective record or visible page changes", () => {
    const page: PracticeSearchResult = {
      query: "tool", page: 1, total: 1, activeTotal: 1, now: "2027-03-02T12:00:00.000Z", nextChangeAt: active.endsAt,
      revision: "a".repeat(64), items: [active], hasMore: false,
    };
    expect(sameSpendingRecord(page.revision, page, "calendar")).toBe(true);
    expect(sameSpendingRecord(undefined, page, "calendar")).toBe(false);
    expect(sameSpendingRecord("b".repeat(64), page, "calendar")).toBe(false);
    expect(sameSpendingRecord(page.revision, page, "other")).toBe(false);
    expect(sameSpendingRecord(page.revision, { ...page, items: [{ ...active, method: "SHIFT" }] }, "calendar")).toBe(false);
  });
});

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => vi.unstubAllGlobals());

describe("citing the relevant spending record", () => {
  it.each(["en", "es"] as const)("shows one-time scope, source, next step and fallback in %s", locale => {
    const href = "/" + locale + "/workspaces/studio/practices?case=calendar";
    function render(item: PracticeSearchItem, raw: string, verified = true) {
      const provider = {
        locale, messages: locale === "en" ? en : es, timeZone: "UTC",
        children: createElement(Spending, {
          item, href, check: { caseId: item.caseId, raw, verified }, update: vi.fn(), verify: vi.fn(),
        }),
      };
      return renderToStaticMarkup(createElement(NextIntlClientProvider, provider));
    }
    const match = render(active, "270,00");
    expect(match).toContain('data-spending-result="recorded"');
    expect(match).toContain(advice.source);
    expect(match).toContain(href);
    expect(match).toContain(locale === "en" ? "cannot be reused" : "no se puede reutilizar");
    expect(render(active, "270", false)).not.toContain("data-spending-result");
    expect(render(active, "270.001")).not.toContain("data-spending-result");
    expect(render(advice, "270")).toContain("Bee");
    expect(render({ ...quoted, phase: "EXPIRED" }, "270")).toContain(advice.fallback);
    expect(render(advice, "300,01")).toContain(locale === "en" ? "€300.01" : "300,01");
  });
});
