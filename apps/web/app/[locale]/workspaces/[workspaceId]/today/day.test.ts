import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemberDay } from "@/lib/member-day";
import en from "@/messages/en.json";
import es from "@/messages/es.json";
import { WORKSPACE_NAV_GROUPS } from "@/lib/nav-config";
import { withMemberViews } from "../member-navigation";
import { buildMobileNavModel } from "../mobile-nav-model";
import { DayPanel } from "./DayPanel";
import { nextDeadline, pageQuery, verifyDay } from "./day-snapshot";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => vi.unstubAllGlobals());

const now = "2026-12-12T08:00:00.000Z";
const endsAt = "2026-12-14T08:00:00.000Z";
function example(view: MemberDay["view"]): MemberDay {
  return {
    view, now, revision: "current", practices: true, commitments: true,
    pages: { page: 1, work: 1 }, total: 1, more: false, workMore: false, workTotal: 1,
    tasks: [{ id: "A", title: "Wednesday handoff", owner: "Bee", due: "2026-12-09T10:00:00.000Z", version: 1, status: "OPEN" }],
    rows: [view === "today" ? {
      id: "thread-1", title: "Friday proposal", version: 2, terms: "Friday 12:00–14:00 UTC",
      kind: "commitment", signal: "REPLY", isOwner: true, peer: "Eli", offer: "COUNTER",
    } : {
      id: "desk", title: "Repair desk", terms: "Help for one shift", signal: "VACANT",
      version: 3, kind: "practice", method: "SHIFT", phase: "OPEN", owner: null, lead: "Eli",
      source: "Workshop roster 3", fallback: "Keep the desk closed", endsAt,
    }],
  };
}

function render(day: MemberDay, locale: "en" | "es" = "en") {
  const providerProps = {
    locale, messages: locale === "en" ? en : es, timeZone: "UTC",
    children: createElement(DayPanel, { workspaceId: "test", base: "/" + locale + "/workspaces/test", day }),
  };
  return renderToStaticMarkup(createElement(NextIntlClientProvider, providerProps));
}

describe("member views", () => {
  it("keeps the original modules and puts member views first on the phone", () => {
    const original = WORKSPACE_NAV_GROUPS.flatMap(g => g.items.map(i => i.href));
    const views = withMemberViews(WORKSPACE_NAV_GROUPS, true);
    const model = buildMobileNavModel(views);
    expect(model.primaryItems.map(item => item.href)).toEqual(["/today", "/team", "/actions", "/notifications"]);
    const all = views.flatMap(g => g.items.map(i => i.href));
    expect(all).toEqual(expect.arrayContaining([...original, "/practices"]));
    expect(new Set(all).size).toBe(all.length);
    expect(WORKSPACE_NAV_GROUPS.flatMap(g => g.items.map(i => i.href))).toEqual(original);
    expect(withMemberViews([], true)).toEqual([]);
    expect(withMemberViews(WORKSPACE_NAV_GROUPS, false).flatMap(g => g.items).some(i => i.href === "/practices")).toBe(false);
  });
  it.each(["en", "es"] as const)("keeps private next steps and team fallback separate in %s", locale => {
    const today = render(example("today"), locale);
    expect(today).toContain(locale === "en" ? "Your turn" : "Tu turno");
    expect(today).toContain("/actions/commitments?thread=thread-1");
    expect(today).toContain("Friday 12:00–14:00 UTC");
    expect(today).toContain(locale === "en" ? "Overdue" : "Vencida");
    expect(today).not.toContain("data-print-team");
    const team = render(example("team"), locale);
    expect(team).toContain("data-print-team");
    expect(team).not.toContain("Friday");
    expect(team).not.toContain("/actions/commitments");
    expect(team).toContain("Keep the desk closed");
    expect(team).toContain("Workshop roster 3");
    expect(team).toContain("/practices?case=desk");
    expect(team).toContain("Wednesday handoff");
  });
  it.each(["en", "es"] as const)("does not name a placeholder as the other person on a paused offer in %s", locale => {
    const day = example("today");
    const offer = day.rows[0];
    if (offer.kind !== "commitment") throw new Error("Expected an offer");
    const text = (locale === "en" ? en : es).memberDay;
    const html = render({ ...day, rows: [{ ...offer, signal: "PAUSED", peer: null }] }, locale);
    expect(html).toContain(text.onHold);
    expect(html).not.toContain(text.unknown);
  });
  it("preserves both page positions instead of treating an out-of-range page as an empty list", () => {
    const day = { ...example("team"), pages: { page: 2, work: 5 }, tasks: [], more: true };
    const html = render(day);
    expect(html).toContain("page=3&amp;work=5#page");
    expect(html).toContain("page=2&amp;work=4#work");
    expect(html).toContain(en.memberDay.outOfRange);
    expect(html).not.toContain(en.memberDay.noWork);
    expect(pageQuery(day.pages)).toEqual("?page=2&work=5");
  });
  it("omits disabled entry points even on an empty page", () => {
    const html = render({ ...example("today"), practices: false, commitments: false, rows: [], total: 0 });
    expect(html).not.toContain("/actions/commitments");
    expect(html).not.toContain("/practices");
    expect(html).toContain(en.memberDay.notEnabled);
  });
  it("requires a fresh, identical snapshot before printing", async () => {
    const day = example("team");
    expect(nextDeadline(day)).toBe(Date.parse(endsAt));
    const response = vi.fn()
      .mockResolvedValueOnce(Response.json({ now, revision: "current" }))
      .mockResolvedValueOnce(Response.json({ now, revision: "different" }))
      .mockResolvedValueOnce(Response.json({ now: endsAt, revision: "current" }))
      .mockResolvedValueOnce(Response.json({ now: "invalid", revision: "current" }))
      .mockResolvedValueOnce(new Response("", { status: 403 }))
      .mockRejectedValueOnce(new Error("disconnected"));
    vi.stubGlobal("fetch", response);
    const check = () => verifyDay(day, "ws", new AbortController().signal);
    expect(await check()).toBe(now);
    expect(response).toHaveBeenCalledWith("/api/workspaces/ws/member-day?page=1&work=1&view=team", expect.objectContaining({ cache: "no-store" }));
    for (let count = 0; count < 5; count++) expect(await check()).toBeNull();
  });
});
