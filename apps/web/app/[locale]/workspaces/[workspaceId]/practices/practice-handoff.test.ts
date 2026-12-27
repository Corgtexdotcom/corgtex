import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PracticeBoard, PracticeState } from "@corgtex/domain";
import en from "@/messages/en.json";
import es from "@/messages/es.json";
import { PracticePanel } from "./PracticePanel";
import { responseDraftKey } from "./practice-input";
import { expandForPrint, pageQuery, verifySnapshot } from "./practice-snapshot";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/own-work", () => ({ publishOwnWork: vi.fn() }));
beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => vi.unstubAllGlobals());

function exampleBoard(state: Partial<PracticeState>, memberId = "lead"): PracticeBoard {
  const now = "2026-01-15T11:00:00.000Z";
  const members = [{ id: "lead", name: "Nia" }, { id: "A", name: "Jo" }];
  return {
    now, isAdmin: false, memberId, members, page: 1, hasMore: false,
    items: [{
      caseId: "a", version: 2, activeIds: members.map(member => member.id), events: [],
      state: {
        method: "CONSENT", title: "Staggered pickup", phase: "OPEN", revision: 1, terms: "Keep both pickup slots",
        issuerId: "lead", leadId: "lead", eligibleIds: ["A"], openedAt: now, endsAt: "2026-01-29T12:00:00.000Z",
        source: "Member agreement", fallback: "Use the original slot", passed: [], decisions: {}, advice: {}, ...state,
      },
    }],
  };
}

function render(state: Partial<PracticeState>, locale: "en" | "es" = "en", memberId = "lead", focused = true, page?: Partial<PracticeBoard>) {
  const board = { ...exampleBoard(state, memberId), ...page };
  const provider = {
    locale, messages: locale === "en" ? en : es, timeZone: "UTC",
    children: createElement(PracticePanel, { workspaceId: "sample", board, focused }),
  };
  return renderToStaticMarkup(createElement(NextIntlClientProvider, provider));
}

describe("practice handoff", () => {
  it.each(["en", "es"] as const)("distinguishes the early stop from the old deadline and a vacant shift in %s", locale => {
    const board = exampleBoard({ method: "SHIFT", phase: "STOPPED", reason: "Road closed" });
    const record = board.items[0];
    record.events = [{ version: 2, at: board.now, actorId: "lead", step: { kind: "STOP", evidence: "Road closed" } }];
    const html = render(record.state, locale, "A", true, board);
    const t = (locale === "en" ? en : es).practices;
    expect(html).toContain(t.scheduledEnd);
    expect(html).toContain(t.endedAt);
    expect(html).toContain(t.fallbackNow);
    expect(html).not.toContain(t.noOwner);
    expect(html).not.toContain("data-step=");
  });

  it("shows fallback and source after expiry in both languages without decision controls", () => {
    for (const locale of ["en", "es"] as const) {
      const html = render({ phase: "EXPIRED", endsAt: "2026-01-15T11:00:00.000Z" }, locale);
      expect(html).toContain("Use the original slot");
      expect(html).toContain("Member agreement");
      expect(html).toContain(locale === "en" ? "Expired" : "Vencida");
      expect(html).not.toContain("data-step=");
    }
  });

  it.each([true, false])("preserves blocked and missing seats on the ballot with focused=%s", focused => {
    const html = render({
      method: "BALLOT", rule: "MAJORITY", eligibleIds: ["A", "lead"], decisions: { A: "BLOCK" },
    }, "en", "lead", focused);
    expect(html).toContain('data-outcome="REVIEW"');
    expect(html).toContain("Majority of all seats");
    expect(html).toContain("Block <b>1</b>");
    expect(html).toContain("No response <b>1</b>");
    expect(html).not.toContain('data-step="DECIDE"');
  });

  it.each(["en", "es"] as const)("explains attribution before voting and keeps a numerical majority pending in %s", locale => {
    const messages = (locale === "en" ? en : es).practices;
    const state: Partial<PracticeState> = {
      method: "BALLOT", rule: "MAJORITY", eligibleIds: ["A", "B", "lead"], decisions: { A: "YES", B: "YES" },
    };
    const html = render(state, locale);
    expect(html).toContain('data-outcome="PENDING"');
    expect(html).not.toContain(messages.result.MET);
    expect(html).not.toContain('data-step="DECIDE"');
    const form = html.split('data-step="RESPOND"')[1];
    expect(form).toContain(messages.voteVisibility);
    expect(form.indexOf(messages.voteVisibility)).toBeLessThan(form.indexOf('name="choice"'));
    expect(form.match(/aria-describedby=/g)).toHaveLength(2);
    const complete = render({ ...state, decisions: { ...state.decisions, lead: "NO" } }, locale);
    expect(complete).toContain(messages.recordedVote);
    expect(complete).toContain('data-my-vote="NO"');
    expect(complete).toContain('data-outcome="MET"');
    expect(complete).toContain('data-step="DECIDE"');
  });

  it.each(["en", "es"] as const)("compares only the previous revision and latest personal response before answering in %s", locale => {
    const board = exampleBoard({ revision: 3 }, "A");
    const record = board.items[0];
    const at = board.now;
    record.events = [
      { version: 2, actorId: "A", at, step: { kind: "RESPOND", choice: "YES", evidence: "Old reply" } },
      { version: 3, actorId: "lead", at, step: { kind: "REVISE", terms: "East gate", evidence: "Road works" } },
      { version: 4, actorId: "A", at, step: { kind: "RESPOND", choice: "NO", evidence: "Wrong turn" } },
      { version: 5, actorId: "A", at, step: { kind: "RESPOND", choice: "BLOCK", evidence: "No ramp" } },
      { version: 6, actorId: "lead", at, step: { kind: "REVISE", terms: record.state.terms, evidence: "New ramp" } },
    ];
    record.version = 6;
    const t = (locale === "en" ? en : es).practices;
    const review = () => render({}, locale, "A", true, board).split("data-consent-review")[1]?.split('name="choice"')[0];
    for (const label of ["East gate", "No ramp", "New ramp", t.respondAgain, t.responseVisibility]) expect(review()).toContain(label);
    expect(review()).not.toContain("Wrong turn");
    record.events.splice(2, 2);
    expect(review()).not.toContain(t.earlierResponse);
    record.state.decisions.A = "YES";
    expect(review()).toContain(t.recordedResponse);
    expect(review()).not.toContain(t.respondAgain);
    record.activeIds = ["lead"];
    expect(review()).toBeUndefined();
  });

  it.each(["BLOCK", "NO", "ABSTAIN"] as const)("allows revision after %s even with replies missing", choice => {
    const html = render({ eligibleIds: ["A", "lead"], decisions: { A: choice } });
    expect(html).toContain("Nia can revise the terms");
    expect(html).not.toContain('data-step="DECIDE"');
  });

  it.each(["BALLOT", "CONSENT"] as const)("keeps drafts only across peer responses on the same %s revision", method => {
    const record = exampleBoard({ method, eligibleIds: ["A", "lead"], rule: method === "BALLOT" ? "MAJORITY" : undefined }).items[0];
    const vote = { at: record.state.openedAt, step: { kind: "RESPOND", choice: "YES", evidence: "OK" } } as const;
    record.events.push({ ...vote, version: 2, actorId: "A" });
    const key = responseDraftKey(record, "A");
    expect(key).toBeTruthy();
    record.events.push({ ...vote, version: ++record.version, actorId: "lead" });
    expect(responseDraftKey(record, "A")).toBe(key);
    expect(responseDraftKey({ ...record, state: { ...record.state, revision: 2 } }, "A")).not.toBe(key);
    expect(responseDraftKey(record, "lead")).not.toBe(key);
    expect(responseDraftKey({ ...record, caseId: "b" }, "A")).not.toBe(key);
    expect(responseDraftKey({ ...record, activeIds: ["lead"] }, "A")).toBeNull();
    record.events.push({ ...vote, version: ++record.version, actorId: "A" });
    expect(responseDraftKey(record, "A")).not.toBe(key);
    record.state.phase = "REVIEW";
    expect(responseDraftKey(record, "A")).toBeNull();
  });

  it("shows the amount and limit together and requires advice before deciding", () => {
    const quote = { method: "ADVICE", amountCents: 27000, ceilingCents: 30000 } as const;
    const html = render(quote);
    expect(html).toContain("€270.00 / €300.00");
    expect(html).not.toContain('data-step="DECIDE"');
    expect(render({ ...quote, advice: { A: "Trial only" } })).toContain('data-step="DECIDE"');
  });

  it.each(["en", "es"] as const)("puts the replacement scope before advice, even at the same price in %s", locale => {
    const board = exampleBoard({ method: "ADVICE", revision: 2, amountCents: 0, ceilingCents: 20000 }, "A");
    const record = board.items[0];
    const { now: at } = board;
    const quote = { kind: "QUOTE", recurring: false, amountCents: 0 } as const;
    record.version = 4;
    record.events = [
      { version: 1, actorId: "lead", at, step: { ...record.state, kind: "OPEN" } },
      { version: 2, actorId: "lead", at, step: { ...quote, evidence: "Delivery" } },
      { version: 3, actorId: "A", at, step: { kind: "ADVISE", evidence: "Send to office" } },
      { version: 4, actorId: "lead", at, step: { ...quote, evidence: "Pickup only" } },
    ];
    const html = render({}, locale, "A", false, board);
    const [summary, history] = html.split('data-handoff="history"');
    const label = locale === "es" ? "Presupuesto" : "Quote";
    expect(summary.split('data-step="ADVISE"')[0]).toContain("Pickup only");
    expect(summary).toContain((locale === "es" ? es : en).practices.samePrice);
    expect(summary).not.toMatch(/Send to office|Delivery/);
    expect(history.split(label + " 1")).toHaveLength(3);
    expect(history).toContain(label + " 2");
  });

  it("offers a one-step claim only to named volunteers", () => {
    expect(render({ method: "SHIFT" })).not.toContain('data-step="CLAIM"');
    const html = render({ method: "SHIFT" }, "en", "A");
    expect(html).toContain('data-step="CLAIM"');
    expect(html).toContain('data-step="PASS"');
    expect(html).not.toContain('data-step="RELEASE"');
    expect(html).toMatch(/<article[^>]+data-ready="false"/);
    expect(html).toMatch(/<button[^>]+data-step="CLAIM"[^>]+disabled=""/);
  });

  it.each(["en", "es"] as const)("identifies the remaining volunteer after reinstatement in %s", locale => {
    const board = exampleBoard({ method: "SHIFT", eligibleIds: ["A", "B"] }, "A");
    board.members.push({ id: "B", name: "Sam" });
    board.items[0].activeIds = ["lead", "B"];
    const previous = render({}, locale, "A", true, board);
    expect(previous).toContain(locale === "en" ? "(1 of 2)" : "(1 de 2)");
    expect(previous).toContain(locale === "en" ? "Only Sam can claim" : "Solo Sam puede aceptar");
    expect(previous).toContain(locale === "en" ? "No longer eligible" : "Ya no puede participar");
    expect(previous).toContain("Use the original slot");
    expect(previous).not.toContain("data-step=");
    const remaining = render({}, locale, "B", true, { ...board, memberId: "B" });
    expect(remaining).toContain('data-step="CLAIM"');
    expect(remaining).not.toContain('data-step="RELEASE"');
  });

  it("carries the same opening through both page links while latest and detail links clear it", () => {
    const through = "ec9c7f5a-184f-47c1-acd3-61b21e860d5f";
    const html = render({}, "en", "lead", false, { page: 2, hasMore: true, through });
    expect(html).toContain(`href="?page=1&amp;through=${through}"`);
    expect(html).toContain(`href="?page=3&amp;through=${through}"`);
    expect(html).toContain('href="?page=1"');
    expect(html).toContain('href="?case=a"');
    expect(pageQuery(2, through)).toBe(`?page=2&through=${through}`);
  });

  it("labels both disclosure sections and shows instructions for unverified printing", () => {
    const ids = ["A", "B", "C", "D", "E", "F", "G"];
    for (const locale of ["en", "es"] as const) {
      const html = render({ eligibleIds: ids }, locale, "lead", false);
      expect(html).toContain('data-handoff="participants"');
      expect(html).toContain('data-handoff="history"');
      expect(html).toContain('dateTime="2026-01-15T11:00:00.000Z"');
      expect(html).toContain((locale === "en" ? en : es).practices.printNote);
      expect(html).toContain((locale === "en" ? en : es).practices.printInstructions);
      expect(html).not.toContain("data-verified-print");
    }
  });

  it("expands large groups and collapsed history for every print, then restores the reader's view", () => {
    const events = new EventTarget();
    vi.stubGlobal("window", events);
    const sections = [{ open: false }, { open: false }, { open: true }];
    const cleanup = expandForPrint(() => sections);
    events.dispatchEvent(new Event("beforeprint"));
    expect(sections.map(s => s.open)).toEqual([true, true, true]);
    events.dispatchEvent(new Event("afterprint"));
    expect(sections.map(s => s.open)).toEqual([false, false, true]);
    sections[0].open = true;
    events.dispatchEvent(new Event("beforeprint"));
    events.dispatchEvent(new Event("afterprint"));
    expect(sections.map(s => s.open)).toEqual([true, false, true]);
    cleanup();
    events.dispatchEvent(new Event("beforeprint"));
    expect(sections[1].open).toBe(false);
  });
});

describe("practice snapshot verification", () => {
  const url = "/api/workspaces/sample/practices?case=a";
  const board = exampleBoard({ method: "SHIFT", phase: "ACTIVE", ownerId: "A" });
  const now = "2026-01-15T11:00:24.000Z";
  const signal = new AbortController().signal;

  it("uses an uncached read and the new server time only for an unchanged handoff", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ ...board, now }));
    vi.stubGlobal("fetch", fetch);
    expect(await verifySnapshot(board, url, signal)).toEqual({ status: "current", now });
    expect(fetch).toHaveBeenCalledWith(url, { cache: "no-store", signal });
  });

  it("requires a fresh render after a stop, expiry, lost eligibility or missing record", async () => {
    const record = board.items[0];
    for (const change of [
      { items: [{ ...record, version: 3, state: { ...record.state, phase: "STOPPED" } }] },
      { items: [{ ...record, state: { ...record.state, phase: "EXPIRED" } }] },
      { items: [{ ...record, activeIds: ["lead"] }] },
      { members: [] }, { items: [] },
    ]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ...board, now, ...change })));
      expect(await verifySnapshot(board, url, signal)).toEqual({ status: "changed" });
    }
  });

  it("discards drafts on a change of viewer or loss of member or admin access", async () => {
    for (const response of [
      ...[401, 403, 404].map(status => new Response(null, { status })),
      Response.json({ ...board, memberId: "A" }), Response.json({ ...board, isAdmin: true }),
    ]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
      expect(await verifySnapshot(board, url, signal)).toEqual({ status: "revoked" });
    }
  });

  it("blocks a transiently unverifiable board until the exact snapshot is checked again", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(board, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ ...board, now: "invalid" }))
      .mockResolvedValueOnce(new Response("bad data"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(Response.json({ ...board, now }));
    vi.stubGlobal("fetch", fetch);
    for (let i = 0; i < 4; i++) expect(await verifySnapshot(board, url, signal)).toEqual({ status: "retry" });
    expect(await verifySnapshot(board, url, signal)).toEqual({ status: "current", now });
  });
});
