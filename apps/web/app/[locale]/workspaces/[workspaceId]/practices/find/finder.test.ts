import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PracticeSearchItem, PracticeSearchResult } from "@corgtex/domain";
import en from "@/messages/en.json";
import es from "@/messages/es.json";
import { PracticeFinder } from "./PracticeFinder";
import { checkResult, findRecords, nextChange, readSearchPage } from "./search-response";

const now = "2027-03-02T12:00:00.000Z";
const later = "2027-03-03T12:00:00.000Z";
const rule: PracticeSearchItem = {
  title: "Repair café", caseId: "cafe", method: "SHIFT", version: 2, phase: "ACTIVE", signal: null,
  endsAt: later, applies: "TERMS", source: "Minutes 4", terms: "Open the courtyard", fallback: "Keep the gate locked",
  lead: "Bee", owner: "Eli",
};
const page: PracticeSearchResult = {
  revision: "a".repeat(64),
  query: "", page: 1, now, nextChangeAt: later, activeTotal: 1, total: 1, hasMore: false, items: [rule],
};

function render(initial: PracticeSearchResult | null, locale: "en" | "es" = "en") {
  const provider = {
    locale, messages: locale === "en" ? en : es, timeZone: "UTC",
    children: createElement(PracticeFinder, { initial, workspaceId: "studio", base: "/" + locale + "/workspaces/studio" }),
  };
  return renderToStaticMarkup(createElement(NextIntlClientProvider, provider));
}

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => vi.unstubAllGlobals());

describe("the authority shown on a search result", () => {
  it.each(["en", "es"] as const)("puts current terms first and preserves the source and private-free link in %s", locale => {
    const text = render(page, locale);
    expect(text).toContain('data-applies="TERMS"');
    expect(text.indexOf(rule.terms)).toBeLessThan(text.indexOf(rule.fallback));
    expect(text).toContain("/" + locale + "/workspaces/studio/practices?case=cafe");
    expect(text).toContain(rule.source);
    expect(text).toContain("Eli");
  });
  it.each(["OPEN", "EXPIRED", "STOPPED", "DECLINED", "REVIEW"] as const)("shows the fallback first for %s", phase => {
    const item: PracticeSearchItem = { ...rule, phase, applies: "FALLBACK", owner: null };
    const text = render({ ...page, activeTotal: 0, items: [item] });
    expect(text).toContain('data-applies="FALLBACK"');
    expect(text.indexOf(rule.fallback)).toBeLessThan(text.indexOf(rule.terms));
    expect(text).not.toContain("Eli");
  });
  it("keeps a failed read distinct from a successful query with no matches", () => {
    expect(render(null)).toContain(en.practiceFinder.failed);
    expect(render(null)).not.toContain(en.practiceFinder.noAnswer);
    const empty = render({ ...page, activeTotal: 0, total: 0, items: [], nextChangeAt: null });
    expect(empty).toContain(en.practiceFinder.noAnswer);
    expect(empty).not.toContain(en.practiceFinder.failed);
  });
  it("uses the earliest deadline including matches on later pages", () => {
    const first = "2027-03-02T13:00:00.000Z";
    expect(nextChange({ ...page, nextChangeAt: first })).toBe(Date.parse(first));
    expect(nextChange({ ...page, items: [], nextChangeAt: null })).toBe(Infinity);
  });
  it("fails closed for a changed query, a truncated page, elapsed terms and conflicting metadata", () => {
    for (const change of [
      { revision: "" }, { query: "another" }, { page: 2 }, { items: [] }, { activeTotal: 2 }, { hasMore: true },
      { now: later }, { nextChangeAt: now }, { total: 2, items: [rule, rule] },
      { items: [{ ...rule, phase: "STOPPED" as const }] },
    ]) {
      expect(() => checkResult({ ...page, ...change }, { query: "", page: 1 })).toThrow();
    }
  });
  it("returns to page one on reordering and never renders a page with a stale offset", async () => {
    const revision = "b".repeat(64);
    const second = { ...page, revision, total: 13, page: 2 };
    const first = { ...page, revision, total: 13, activeTotal: 12, hasMore: true,
      items: Array.from({ length: 12 }, (_, i) => ({ ...rule, caseId: String(i) })) };
    const api = vi.fn().mockResolvedValueOnce(Response.json(second)).mockResolvedValueOnce(Response.json(first))
      .mockResolvedValueOnce(Response.json(second));
    vi.stubGlobal("fetch", api);
    const request = { query: "", page: 2 };
    const signal = new AbortController().signal;
    await expect(readSearchPage("studio", request, signal, page.revision)).resolves.toEqual({ result: first, restarted: true });
    await expect(readSearchPage("studio", request, signal, revision)).resolves.toEqual({ result: second, restarted: false });
    expect(api.mock.calls.map(([, options]) => JSON.parse(options.body).page)).toEqual([2, 1, 2]);
  });
  it("fails closed when the new first page cannot be verified", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ ...page, total: 13, page: 2 }))
      .mockResolvedValueOnce(new Response(null, { status: 403 })));
    await expect(readSearchPage("studio", { query: "", page: 2 }, new AbortController().signal, "b".repeat(64)))
      .rejects.toThrow("Search unavailable");
  });
  it("keeps the query in the POST body and rejects a failed refresh", async () => {
    const api = vi.fn().mockResolvedValueOnce(Response.json({ ...page, query: "café" }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    vi.stubGlobal("fetch", api);
    const query = { page: 1, query: "café" };
    const signal = new AbortController().signal;
    await expect(findRecords("two/parts", query, signal)).resolves.toMatchObject(query);
    expect(api).toHaveBeenCalledWith("/api/workspaces/two%2Fparts/practices/search", expect.objectContaining({
      method: "POST", body: JSON.stringify(query), cache: "no-store", redirect: "error", signal,
    }));
    await expect(findRecords("two/parts", query, signal)).rejects.toThrow();
  });
});
