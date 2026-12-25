import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import es from "@/messages/es.json";
import CommitmentsPage from "./page";

const fixture = vi.hoisted(() => ({
  locale: "en" as "en" | "es", read: vi.fn(), list: vi.fn(),
  AppError: class extends Error { constructor(public status: number) { super("Private details"); } },
}));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found"); } }));
vi.mock("@/lib/auth", () => ({ requirePageActor: async () => ({ kind: "user", user: { id: "user" } }) }));
vi.mock("@corgtex/domain", () => ({
  AppError: fixture.AppError, getCommitmentThread: fixture.read, listCommitments: fixture.list,
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => createTranslator({
    locale: fixture.locale, messages: fixture.locale === "es" ? es : en, namespace: "commitments",
  }),
  getLocale: async () => fixture.locale,
}));
vi.mock("./actions", () => ({ saveCommitment: vi.fn() }));

const threadId = "aac0a223-afa9-4b00-a755-dbf998ef02a5";
const params = Promise.resolve({ workspaceId: "studio" });
const members = ["Ari", "Bee"].map(id => ({ id, user: { displayName: id, email: id + "@example.test" } }));
const first = {
  threadId, ownerMemberId: "Ari", partnerMemberId: "Bee", actorMemberId: "Ari", version: 1,
  title: "Review draft", terms: "Friday morning", kind: "OFFER", createdAt: new Date("2026-12-01T08:00:00Z"),
};
const counter = { ...first, actorMemberId: "Bee", version: 2, kind: "COUNTER", terms: "Friday afternoon" };
const focused = { memberId: "Ari", members, current: counter, history: [first, counter], work: new Map() };

async function render(search: { thread?: string; page?: string } = { thread: threadId }) {
  const page = await CommitmentsPage({ params, searchParams: Promise.resolve(search) });
  const provider = {
    locale: fixture.locale, messages: fixture.locale === "es" ? es : en, timeZone: "UTC", children: page,
  };
  return renderToStaticMarkup(createElement(NextIntlClientProvider, provider));
}

describe("private offer detail", () => {
  beforeEach(() => {
    vi.stubGlobal("React", React);
    vi.stubEnv("CORGTEX_COMMITMENTS", "1");
    fixture.locale = "en";
    fixture.read.mockResolvedValue(focused);
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

  it("links each inbox item to its private history without revealing earlier terms on the list", async () => {
    fixture.list.mockResolvedValue({ memberId: "Ari", members, items: [counter], hasMore: false });
    const html = await render({});
    expect(html).toContain(`href="?thread=${threadId}"`);
    expect(html).not.toContain(first.terms);
    expect(fixture.read).not.toHaveBeenCalled();
  });

  it.each(["en", "es"] as const)("distinguishes the proposal awaiting reply from previous terms in %s", async locale => {
    fixture.locale = locale;
    const text = (locale === "en" ? en : es).commitments;
    const html = await render();
    expect(fixture.list).not.toHaveBeenCalled();
    expect(html).toContain(text.privateHistory);
    const [card, log] = html.split("<ol ");
    expect(card).toContain(text.yourReply);
    expect(card).toContain(counter.terms);
    expect(card).not.toContain(first.terms);
    expect(card).toContain('data-kind="REPLY"');
    expect(card).toContain(text.accept);
    expect(card).toContain(text.decline);
    expect(card).toContain(text.other);
    expect(card).toContain('name="terms"');
    expect(card).not.toContain("<details");
    expect(card).not.toContain('checked=""');
    expect(card.match(/<button[^>]*type="submit"[^>]*>/g)).toEqual([expect.stringContaining("disabled")]);
    expect(card).toContain('name="expectedVersion" value="2"');
    expect(card).not.toContain('data-kind="OFFER"');
    expect(log).toContain(text.earlierTerms);
    expect(log).toContain(text.currentTerms);
    expect(log).toContain(first.terms);
    expect(log.indexOf(first.terms)).toBeLessThan(log.indexOf(counter.terms));
    expect(log).not.toContain("<form");
    expect(html).toContain('id="offer-history"');
    expect(html).toContain('role="status" aria-atomic="true"');
  });

  it("gives the active sender only withdrawal", async () => {
    fixture.read.mockResolvedValueOnce({ ...focused, memberId: "Bee" });
    const sent = await render();
    expect(sent).toContain("Waiting for Ari");
    expect(sent).toContain('data-kind="WITHDRAW"');
    expect(sent).not.toContain('data-kind="REPLY"');
    expect(sent).not.toContain('data-kind="DECLINE"');
  });

  it.each(["en", "es"] as const)("permits only the correct closing step on a paused counteroffer in %s", async locale => {
    fixture.locale = locale;
    const text = (locale === "en" ? en : es).commitments;
    for (const [memberId, absent, kind] of [["Ari", "Bee", "DECLINE"], ["Bee", "Ari", "WITHDRAW"]] as const) {
      const remaining = { memberId, members: members.filter(m => m.id === memberId) };
      fixture.read.mockResolvedValueOnce({ ...focused, ...remaining });
      fixture.list.mockResolvedValueOnce({ ...remaining, items: [counter], hasMore: false });
      for (const html of [await render(), await render({})]) {
        expect(html).toContain(text.pausedHint);
        expect(html).toContain(text.submit[kind]);
        expect(html.match(/<form\b[^>]*data-kind="\w+"/g)).toEqual([expect.stringContaining(`data-kind="${kind}"`)]);
        expect(html).toContain('name="expectedVersion" value="2"');
        expect(html).not.toContain(absent);
        expect(html).not.toContain("<textarea");
      }
    }
  });

  it.each(["ACCEPT", "DECLINE", "WITHDRAW"])("shows the final outcome after %s without another response form", async kind => {
    const current = { ...counter, version: 3, kind, actorMemberId: kind === "WITHDRAW" ? "Bee" : "Ari",
      actionId: kind === "ACCEPT" ? "result" : null };
    fixture.read.mockResolvedValue({ ...focused, current, history: [...focused.history, current] });
    const html = await render();
    expect(html).not.toContain("<form");
    if (kind === "ACCEPT") {
      expect(html).toContain("Accepted version 2");
      expect(html).toContain('/en/workspaces/studio/actions/result');
      expect(html).toContain(en.commitments.snapshot);
    } else {
      expect(html).toContain(en.commitments.noNewWork);
      expect(html).not.toContain(en.commitments.openAction);
    }
  });

  it.each(["en", "es"] as const)("distinguishes a handoff from the original offer and opens the exact result in %s", async locale => {
    fixture.locale = locale;
    const text = (locale === "en" ? en : es).commitments;
    const current = { ...counter, kind: "ACCEPT", version: 3, actorMemberId: "Ari", actionId: "north" };
    const work = new Map([["north", { status: "COMPLETED", assignee: "Cleo", hasResult: true }]]);
    fixture.read.mockResolvedValue({ ...focused, work, current, history: [...focused.history, current] });
    fixture.list.mockResolvedValue({ ...focused, work, items: [current], hasMore: false });
    for (const html of [await render(), await render({})]) {
      expect(html).toContain(text.workStatus.COMPLETED);
      expect(html).toContain(text.assignedTo.replace("{name}", "Cleo"));
      expect(html).toContain(text.viewResult);
      expect(html).toContain(`href="/${locale}/workspaces/studio/actions/north#completion"`);
      expect(html).not.toContain(text.checkAction);
    }
  });

  it("retains the direct link for a retry, without falling back to the inbox", async () => {
    fixture.read.mockRejectedValueOnce(new Error("Private details"));
    const html = await render();
    expect(html).toContain(en.commitments.loadFailed);
    expect(html).toContain(`href="?thread=${threadId}"`);
    expect(html).not.toContain("Private details");
    expect(fixture.list).not.toHaveBeenCalled();
  });

  it("treats forbidden and missing offers alike, and refuses ambiguous or disabled links", async () => {
    for (const status of [403, 404]) {
      fixture.read.mockRejectedValueOnce(new fixture.AppError(status));
      await expect(render()).rejects.toThrow("not found");
    }
    await expect(render({ thread: threadId, page: "2" })).rejects.toThrow("not found");
    await expect(render({ thread: "" })).rejects.toThrow("not found");
    vi.stubEnv("CORGTEX_COMMITMENTS", "0");
    await expect(render()).rejects.toThrow("not found");
    expect(fixture.read).toHaveBeenCalledTimes(2);
    expect(fixture.list).not.toHaveBeenCalled();
  });
});
