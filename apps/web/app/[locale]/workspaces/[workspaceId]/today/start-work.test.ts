import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import es from "@/messages/es.json";
import { NewPractice } from "../practices/PracticeForms";
import { methods } from "../practices/practice-input";
import { StartWork } from "./StartWork";

vi.mock("@/lib/own-work", () => ({ publishOwnWork: vi.fn() }));
beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => vi.unstubAllGlobals());

const full = { workspaceId: "studio", memberId: "me", admin: true, hasPeer: true, practices: true, commitments: true };

describe.each(["en", "es"] as const)("start work in %s", locale => {
  const messages = locale === "es" ? es : en;
  const base = "/" + locale + "/workspaces/studio";
  function render(children: React.ReactElement) {
    const props = { children, locale, messages, timeZone: "UTC" };
    return renderToStaticMarkup(createElement(NextIntlClientProvider, props));
  }
  function start(props: Partial<typeof full>) {
    return render(createElement(StartWork, { ...full, ...props, base }));
  }

  it("gives a solo founder useful work before they have a team", () => {
    const solo = start({ hasPeer: false });
    expect(solo).toContain(messages.startWork.title);
    expect(solo).toContain("data-own-work");
    expect(solo).toContain(base + "/settings?tab=members");
    expect(solo).not.toContain("/practices?start=");
    expect(solo).not.toContain("/actions/commitments");
    expect(start({ admin: false, hasPeer: false })).not.toContain("/settings");
  });

  it("keeps member, admin and disabled sources distinct", () => {
    const member = start({ admin: false });
    expect(member).toContain(base + "/actions/commitments");
    expect(member).toContain(base + "/practices/find");
    expect(member).not.toContain("/practices?start=");
    expect(start({ commitments: false })).not.toContain("/actions/commitments");
    expect(start({ practices: false })).not.toContain("/practices");
    const off = start({ commitments: false, practices: false });
    expect(off).toContain("data-own-work");
    expect(off).toContain(base + "/team");
  });

  it.each(methods)("offers the %s form with examples and no invented authority", preset => {
    expect(start({})).toContain(base + "/practices?start=" + preset);
    const form = render(createElement(NewPractice, {
      workspaceId: full.workspaceId, preset, onDenied: vi.fn(),
      board: { memberId: "me", isAdmin: true, members: [{ id: "me", name: "Ari" }, { id: "you", name: "Bee" }],
        page: 1, hasMore: false, items: [], now: "2026-12-14T12:00:00.000Z" },
    }));
    expect(form).toMatch(/<details[^>]* open=""/);
    expect(form).toContain('value="' + preset + '" selected=""');
    expect(form).toContain('placeholder="' + messages.practices.starter[preset].title + '"');
    expect(form).toMatch(/<textarea name="source"[^>]*><\/textarea>/);
    expect(form).toMatch(/<select name="leadId"[^>]*><option value=""[^>]*selected=""/);
    expect(form).not.toMatch(/<input name="endsAt"[^>]*value=/);
  });
});
