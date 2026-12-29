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

function render(day: MemberDay, locale: "en" | "es" = "en", world = false) {
  const providerProps = {
    locale, messages: locale === "en" ? en : es, timeZone: "UTC",
    children: createElement(DayPanel, { workspaceId: "test", base: "/" + locale + "/workspaces/test", day, world }),
  };
  return renderToStaticMarkup(createElement(NextIntlClientProvider, providerProps));
}

describe("member views", () => {
  it("adds World independently of Today without dropping existing mobile destinations or bypassing Actions", () => {
    const groups = WORKSPACE_NAV_GROUPS;
    const world = withMemberViews(groups, true, { home: true, world: true });
    const mobile = buildMobileNavModel(world);
    expect(mobile.primaryItems.map(row => row.href)).toEqual(["/today", "/world", "/actions", "/notifications"]);
    expect(mobile.overflowGroups.flatMap(group => group.items).map(row => row.href)).toContain("/team");
    const alone = withMemberViews(groups, true, { home: false, world: true }).flatMap(group => group.items);
    expect(alone.filter(row => row.href === "/world")).toHaveLength(1);
    expect(alone.some(row => ["/today", "/team", "/practices"].includes(row.href))).toBe(false);
    const restricted = groups.map(group => ({ ...group, items: group.items.filter(row => row.href !== "/actions") }));
    expect(withMemberViews(restricted, true, { world: true })).toEqual(restricted);
    expect(withMemberViews(groups, true, { home: false, world: false })).toEqual(groups);
  });
  it.each(["en", "es"] as const)("links an authorized member to World in the same workspace in %s", locale => {
    expect(render(example("today"), locale)).not.toContain("/world");
    const html = render(example("today"), locale, true);
    expect(html).toContain(`href="/${locale}/workspaces/test/world"`);
    expect(html).toContain((locale === "en" ? en : es).nav.memberWorld);
  });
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
  it.each(["en", "es"] as const)("links the precise role delivery and preserves its page and expiry in %s", locale => {
    const day = example("today");
    day.pages.trips = 2;
    day.deliveries = { items: [{ id: "load", label: "Order 4", stage: "Dispatch", party: "West Pier", supplier: "North Mill",
      units: 8, unit: "kits", flow: "Production", flowPage: 2, direction: "outbound", eta: now,
      carrier: "Express", expiresAt: endsAt }], more: true };
    const html = render(day, locale, true);
    expect(html).toContain("world?batchId=load&amp;flowPage=2");
    expect(html).toContain(locale === "en" ? "ETA passed" : "Hora prevista superada");
    expect(html).toContain("West Pier");
    expect(html).toContain("Order 4");
    expect(html).toContain(locale === "en" ? "From North Mill" : "De North Mill");
    expect(html).toContain("8 kits · Express");
    expect(html).toContain("work=1&amp;trips=3#trips");
    expect(pageQuery(day.pages)).toBe("?page=1&work=1&trips=2");
    expect(nextDeadline(day)).toBe(Date.parse(endsAt));
  });
  it.each(["en", "es"] as const)("links dispatches with no receipt independently of confirmed deliveries in %s", locale => {
    const day = example("today");
    day.starter = { memberId: "me", admin: false, hasPeer: true };
    day.pages = { ...day.pages, trips: 2, confirmed: 3, untracked: 2 };
    day.untracked = { items: [{ id: "short", label: "Run 6", stage: "Dispatch", supplier: "West Mill",
      units: 8, scrap: 2, unit: "kits", flow: "Production", flowPage: 5, dispatchedAt: now, expiresAt: endsAt }], more: true };
    const html = render(day, locale, true);
    const messages = (locale === "en" ? en : es).memberDay;
    for (const label of [messages.untrackedDispatches, messages.noReceipt, "West Mill", "8 kits", "· 2 kits",
      "today?focus=1&amp;batchId=short&amp;flowPage=5", "trips=2&amp;confirmed=3&amp;untracked=3#untracked",
      "trips=2&amp;confirmed=3#untracked"]) expect(html).toContain(label);
    expect(html).not.toContain("data-confirmed-deliveries");
    expect(nextDeadline(day)).toBe(Date.parse(endsAt));
    expect(render({ ...example("team"), untracked: day.untracked }, locale, true)).not.toContain("West Mill");
  });
  it.each(["en", "es"] as const)("keeps closed shipments apart from transit and the Team view in %s", locale => {
    const day = example("today");
    day.starter = { memberId: "me", admin: false, hasPeer: true };
    day.pages = { ...day.pages, trips: 2, confirmed: 3 };
    day.confirmed = { items: [{ id: "closed", label: "Run 6", stage: "Dispatch", destination: "West Pier", supplier: "South Mill",
      units: 8, scrap: 2, unit: "kits", flow: "Production", flowPage: 5, arrivedAt: now,
      carrier: "Express", shortageOpen: true, expiresAt: endsAt }], more: true };
    const html = render(day, locale, true);
    const lookup = (locale === "en" ? en : es).world.findLot;
    expect(html).toContain(lookup);
    expect(render(day, locale, false)).not.toContain(lookup);
    expect(render({ ...day, view: "team" }, locale, true)).not.toContain(lookup);
    expect(html).toContain("today?focus=1&amp;batchId=closed&amp;flowPage=5");
    expect(html).toContain(locale === "en" ? "Confirmed deliveries" : "Entregas confirmadas");
    expect(html).toContain("Run 6");
    expect(html).toContain(locale === "en" ? "From South Mill" : "De South Mill");
    expect(html).toContain("8 kits · Express");
    expect(html).toContain(locale === "en" ? "Shortage under investigation" : "Faltante en investigación");
    expect(html).toContain("· 2 kits");
    expect(html).toContain("trips=2&amp;confirmed=4#confirmed");
    expect(html).not.toContain("data-role-deliveries");
    expect(nextDeadline(day)).toBe(Date.parse(endsAt));
    expect(render({ ...day, starter: undefined }, locale, true)).toContain("world?batchId=closed&amp;flowPage=5");
    expect(render({ ...example("team"), confirmed: day.confirmed }, locale, true)).not.toContain("West Pier");
  });
  it.each(["en", "es"] as const)("separates work with a colleague from a finished client request in %s", locale => {
    const day = example("today");
    day.starter = { memberId: "me", admin: false, hasPeer: true };
    day.pages = { ...day.pages, requests: 2, followup: 3 };
    const item = { label: "Proof", flow: "Studio", unit: "guides", units: 2, received: 3, flowPage: 4, expiresAt: endsAt };
    day.followup = { items: [
      { ...item, id: "waiting", stage: "Edit", requester: "South", completedAt: null, change: "Update the hours" },
      { ...item, id: "done", stage: "Publish", requester: "North", completedAt: now, change: undefined, clientDecision: "accepted" },
      { ...item, id: "edits", stage: "Publish", requester: "East", completedAt: now, change: undefined, clientDecision: "changes", clientUpdate: true },
      { ...item, id: "ask", stage: "Publish", requester: "West", completedAt: now, change: undefined, clientUpdate: true },
    ], more: true };
    const html = render(day, locale, true);
    expect(html).toContain(locale === "en" ? "Client follow-up" : "Seguimiento de clientes");
    expect(html).toContain("world?batchId=waiting&amp;flowPage=4");
    expect(html).toContain("Update the hours");
    expect(html).toContain("today?focus=1&amp;batchId=done&amp;flowPage=4");
    expect(html).toContain(locale === "en" ? "2 of 3 guides completed" : "Se completaron 2 de 3 guides");
    expect(html).toContain(locale === "en" ? "Client accepted" : "El cliente aceptó");
    expect(html).toContain(locale === "en" ? "Client requested changes" : "El cliente pidió cambios");
    expect(html).toContain(locale === "en" ? "Question or update" : "Pregunta o novedad");
    expect(html).toContain(locale === "en" ? "No client decision recorded" : "Sin decisión del cliente registrada");
    expect(html).toContain("requests=2&amp;followup=4#followup");
    expect(html).not.toContain("data-service-work");
    expect(nextDeadline(day)).toBe(Date.parse(endsAt));
    expect(render({ ...day, starter: undefined }, locale, true)).toContain("world?batchId=done&amp;flowPage=4");
    expect(render({ ...example("team"), followup: day.followup }, locale, true)).not.toContain("Update the hours");
  });
  it.each(["en", "es"] as const)("keeps the client, correction and exact request together in %s", locale => {
    const day = example("today");
    day.pages = { ...day.pages, trips: 2, requests: 3 };
    day.requests = { items: [{ id: "north", label: "Release", stage: "Editing", requester: "North Gallery",
      units: 1, unit: "piece", flow: "Exhibition", flowPage: 4, question: "Which edition?", expiresAt: endsAt,
      update: { kind: "returned", note: "Restore the artist credit." } }], more: true };
    const html = render(day, locale, true);
    expect(html).toContain((locale === "en" ? en : es).memberDay.changesRequested);
    expect(html).toContain((locale === "en" ? en : es).memberDay.decisionNeeded);
    expect(html).toContain("Which edition?");
    expect(html).toContain("North Gallery");
    expect(html).toContain("Restore the artist credit.");
    expect(html).toContain("world?batchId=north&amp;flowPage=4");
    expect(html).toContain("trips=2&amp;requests=4#requests");
    expect(nextDeadline(day)).toBe(Date.parse(endsAt));
  });
  it.each(["en", "es"] as const)("shows what to review when a revision has no handoff note in %s", locale => {
    const day = example("today");
    day.requests = { items: [{ id: "north", label: "Release", stage: "Review", requester: "North Gallery",
      units: 1, unit: "piece", flow: "Exhibition", flowPage: 1, question: null, expiresAt: endsAt,
      requestedChange: "Restore the artist credit.", update: undefined }], more: false };
    const html = render(day, locale, true);
    const t = (locale === "en" ? en : es).memberDay;
    expect(html).toContain(t.reviewChange);
    expect(html).toContain("Restore the artist credit.");
    expect(html).toContain(t.missingHandoff);
    expect(html).not.toContain(t.readyForYou);
    expect(render({ ...example("team"), requests: day.requests }, locale, true)).not.toContain("Restore the artist credit.");
  });
  it.each(["en", "es"] as const)("links each private handoff to the current work or outcome in %s", locale => {
    const day = example("today");
    day.starter = { memberId: "member", hasPeer: true, admin: false };
    const item = { at: now, peer: "Jules", title: "Collect crates", due: endsAt, answeredByMe: false };
    day.handoffDecisions = [
      { ...item, actionId: "east", kind: "DECLINE", owner: "Me", assignedToMe: true, status: "OPEN" },
      { ...item, actionId: "west", kind: "ACCEPT", owner: "Ada", assignedToMe: false, status: "IN_PROGRESS" },
      { ...item, actionId: "south", kind: "ACCEPT", owner: null, assignedToMe: true, status: "COMPLETED" },
    ];
    const html = render(day, locale, true);
    for (const url of ["/today?action=east", "/actions/west", "/world?action=west", "/world?action=east", "/actions/south#completion"]) {
      expect(html).toContain("/" + locale + "/workspaces/test" + url);
    }
    expect(html).toContain("Ada");
    expect(html).not.toContain("/today?action=west");
    expect(html).not.toContain("/world?action=south");
    expect(render({ ...day, view: "team" }, locale, true)).not.toContain("Jules");
  });

  it.each(["en", "es"] as const)("links private questions by step and distinguishes paused reviews in %s", locale => {
    const day = example("today");
    day.questions = { items: Array.from({ length: 4 }, (_, i) => ({
      name: "Mira", title: "Studio hours", askedAt: now, stepId: "step-" + i, canReply: i > 0,
    })), more: true, revisions: [{ name: "Mira", title: "Earlier hours", submittedAt: now, stepId: "original", status: "retrying" }] };
    const html = render(day, locale, true);
    const copy = (locale === "en" ? en : es).agentReview;
    expect(html).toContain(copy.paused);
    expect(html).toContain(copy.revision.retrying);
    expect(html).toContain("/today?focus=1&amp;question=original");
    expect(render({ ...example("team"), questions: day.questions }, locale, true)).not.toContain("Earlier hours");
    expect(html).toContain(copy.limited);
    for (const { stepId } of day.questions.items) expect(html).toContain("/today?focus=1&amp;question=" + stepId);
    expect(render({ ...example("team"), questions: day.questions }, locale, true)).not.toContain("Studio hours");
  });

  it.each(["en", "es"] as const)("pairs saved feedback by checkpoint when same-title drafts finish out of order in %s", locale => {
    const day = example("today");
    day.questions = {
      items: ["second", "first"].map(stepId => ({ name: "Mira", title: "Studio hours", stepId, askedAt: now, canReply: true })),
      revisions: [
        { stepId: "early", nextStepId: "first", status: "ready", name: "Mira", title: "Studio hours", submittedAt: now },
        { stepId: "late", nextStepId: "second", status: "ready", name: "Mira", title: "Studio hours", submittedAt: now },
        { stepId: "older", status: "ready", name: "Mira", title: "Studio hours", submittedAt: now },
      ],
      more: true,
    };
    const html = render(day, locale, true);
    const copy = (locale === "en" ? en : es).agentReview;
    for (const [draft, receipt, number] of [["second", "late", "1"], ["first", "early", "2"]]) {
      const card = html.split(`data-review-pair="${draft}"`)[1].split("</div>")[0];
      expect(card).toContain(`question=${draft}"`);
      expect(card).toContain(`question=${receipt}"`);
      expect(card).toContain(copy.feedbackFor.replace("{number}", number));
      expect(html.split(`question=${receipt}"`)).toHaveLength(2);
    }
    const history = html.split("data-agent-revisions")[1];
    expect(history).toContain('question=older"');
    expect(history).not.toContain("data-review-pair");
    expect(render({ ...example("team"), questions: day.questions }, locale, true)).not.toContain("data-review-pair");
  });

  it.each(["en", "es"] as const)("offers older feedback even when every visible receipt is paired in %s", locale => {
    const day = example("today");
    day.pages.work = 3;
    day.questions = {
      items: [{ name: "Mira", title: "Guide", stepId: "revision", askedAt: now, canReply: true }],
      revisions: [{ stepId: "current", nextStepId: "revision", status: "ready", name: "Mira", title: "Guide", submittedAt: now }],
      more: false, moreRevisions: true,
    };
    const first = render(day, locale, true);
    expect(first).toContain("work=3&amp;reviews=2#reviews");
    expect(first.split("question=current")).toHaveLength(2);
    day.pages.reviews = 2;
    day.questions.earlier = [{ stepId: "old", name: "Mira", title: "Early route", submittedAt: now, status: "ready" }];
    const next = render(day, locale, true);
    expect(next).toContain("reviews=2&amp;focus=1&amp;question=old");
    expect(next).toContain("question=current");
    expect(next).toContain("work=3#reviews");
    expect(next).toContain("work=3&amp;reviews=3#reviews");
    expect(pageQuery(day.pages)).toBe("?page=1&work=3&reviews=2");
    expect(render({ ...day, view: "team" }, locale, true)).not.toContain("Early route");
    day.questions.earlier = [];
    const empty = render(day, locale, true);
    expect(empty).toContain((locale === "en" ? en : es).agentReview.emptyPage);
    expect(empty).toContain("work=3#reviews");
  });

  it.each(["en", "es"] as const)("separates a decision from usable stock at the next stage in %s", locale => {
    const day = example("today");
    day.starter = { memberId: "viewer", admin: false, hasPeer: true };
    day.pages = { ...day.pages, trips: 2, stock: 2 };
    const lot = { label: "Order 4", supplier: "North Mill", unit: "kits", flow: "Production", flowPage: 5, expiresAt: now };
    day.stock = { more: true, items: [
      { ...lot, id: "held", stage: "Inspection", shared: false, units: 30, question: "Wrong color?" },
      { ...lot, id: "ready", stage: "Dispatch", shared: true, units: 18, question: null },
    ] };
    const copy = (locale === "en" ? en : es).memberDay;
    const html = render(day, locale, true);
    for (const text of [copy.stockHeld, copy.stockReady, copy.sharedStage, "Wrong color?", "30 kits", "18 kits",
      "today?focus=1&amp;batchId=held&amp;flowPage=5", "world?batchId=ready&amp;flowPage=5",
      "trips=2&amp;stock=3#stock", "trips=2#stock"]) expect(html).toContain(text);
    expect(nextDeadline(day)).toBe(Date.parse(now));
    expect(render({ ...day, starter: undefined }, locale, true)).toContain("world?batchId=held");
    expect(render({ ...example("team"), stock: day.stock }, locale, true)).not.toContain("North Mill");
  });

  it.each(["en", "es"] as const)("separates an early end from active shifts and preserves the other queues in %s", locale => {
    const day = example("today");
    day.pages = { ...day.pages, requests: 4, stops: 2 };
    day.shiftStops = { more: true, items: [{ id: "south", version: 3, title: "Pickup", terms: "South gate",
      fallback: "Use the cooler", reason: "River rising", endedAt: now, endsAt }] };
    const html = render(day, locale);
    const messages = locale === "en" ? en : es;
    for (const copy of [messages.memberDay.shiftEnded, messages.practices.scheduledEnd, "River rising", "Use the cooler",
      "South gate", "requests=4&amp;stops=3#stops", "requests=4#stops",
      "/practices?case=south"]) expect(html).toContain(copy);
    expect(pageQuery(day.pages)).toBe("?page=1&work=1&requests=4&stops=2");
    expect(nextDeadline(day)).toBe(Date.parse(endsAt));
    expect(render({ ...example("team"), shiftStops: day.shiftStops }, locale)).not.toContain("River rising");
  });

  it.each(["en", "es"] as const)("distinguishes what I voted for from what applies in %s", locale => {
    const day = example("today");
    const votes = [
      { id: "east", version: 5, title: "Pickup", terms: "East gate", fallback: "Use the shed", endsAt,
        choice: "ABSTAIN", phase: "ACTIVE" },
      { id: "west", version: 4, title: "Pickup", terms: "West gate", fallback: "Use the depot", endsAt: now,
        choice: "YES", phase: "EXPIRED" },
    ] as const;
    day.pages = { ...day.pages, requests: 2, votes: 2 };
    day.votes = { items: [...votes], more: true };
    const html = render(day, locale);
    const messages = locale === "en" ? en : es;
    for (const label of [messages.memberDay.myVotes, messages.practices.phase.EXPIRED, messages.practices.choice.ABSTAIN,
      "East gate", "West gate", "Use the depot", "requests=2&amp;votes=3#votes", "requests=2#votes",
      "/practices?case=west", "/practices?case=east"]) expect(html).toContain(label);
    expect(html).not.toContain("Use the shed");
    expect(nextDeadline(day)).toBe(Date.parse(endsAt));
    expect(render({ ...example("team"), votes: day.votes }, locale)).not.toContain("Use the depot");
  });

  it.each(["en", "es"] as const)("separates current consent from an unanswered closed revision in %s", locale => {
    const day = example("today");
    const shared = { title: "Pickup", version: 6, consentRevision: 2, endsAt };
    day.pages = { ...day.pages, votes: 3, consents: 2 };
    day.consents = { items: [
      { ...shared, id: "east", terms: "East gate", fallback: "Use the shed", choice: "YES", phase: "ACTIVE" },
      { ...shared, id: "west", terms: "West gate", fallback: "Use the depot", endsAt: now, choice: null, phase: "EXPIRED" },
    ], more: true };
    const html = render(day, locale);
    const messages = locale === "en" ? en : es;
    for (const label of [messages.memberDay.myConsents, messages.practices.noResponse, messages.practices.recordedResponse,
      "East gate", "Use the shed", "West gate", "Use the depot", "votes=3&amp;consents=3#consents", "votes=3#consents",
      "/practices?case=west", "/practices?case=east"]) expect(html).toContain(label);
    expect(nextDeadline(day)).toBe(Date.parse(endsAt));
    expect(render({ ...example("team"), consents: day.consents }, locale)).not.toContain("Use the depot");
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
