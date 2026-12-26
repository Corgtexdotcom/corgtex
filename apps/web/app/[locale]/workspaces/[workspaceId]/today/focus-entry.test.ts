import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@corgtex/domain";
import { MemberDayPage, type DayProps } from "./MemberDayPage";
import { DeliveryFocus } from "./DeliveryFocus";
import { QuestionFocus } from "./QuestionFocus";
import { DayPanel } from "./DayPanel";
import { ProfileName } from "./ProfileName";
import { StartWork } from "./StartWork";
import { TaskFocus } from "./TaskFocus";

const mocks = vi.hoisted(() => ({
  actor: vi.fn(), world: vi.fn(), focus: vi.fn(), brief: vi.fn(), actions: vi.fn(), incoming: vi.fn(), roleWork: vi.fn(),
}));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found"); } }));
vi.mock("next-intl/server", () => ({ getLocale: async () => "en" }));
vi.mock("@/lib/auth", () => ({ requirePageActor: mocks.actor }));
vi.mock("@corgtex/domain", () => ({
  AppError: class extends Error {
    constructor(public status: number, public code: string, message: string) { super(message); }
  },
  canOpenWorld: mocks.world, requireFocusMember: mocks.focus,
  requireWorkspaceMembership: async () => ({ id: "viewer", role: "CONTRIBUTOR" }),
  resolveWorkspaceModuleAccess: async () => ({ actions: "read", members: "read", roles: "read", circles: "read" }),
  readRoleWork: mocks.roleWork,
  readMemberHandoffs: mocks.incoming,
  getMemberBrief: mocks.brief, listActions: mocks.actions,
}));

const actor = { kind: "user", user: { displayName: "Eli" } };
function open(search: Awaited<DayProps["searchParams"]> = { focus: "1" }, view: "today" | "team" = "today") {
  return MemberDayPage({
    params: Promise.resolve({ workspaceId: "studio" }), searchParams: Promise.resolve(search),
  }, view);
}

describe("Focus entry from Today", () => {
  beforeEach(() => {
    vi.stubGlobal("React", React);
    vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
    vi.stubEnv("CORGTEX_WORLD", "1");
    mocks.actor.mockResolvedValue(actor);
    mocks.world.mockResolvedValue(true);
    mocks.incoming.mockResolvedValue(null);
    mocks.focus.mockResolvedValue({ id: "viewer" });
    mocks.brief.mockResolvedValue({ memberId: "viewer", total: 0, items: [], hasPeer: true });
    mocks.actions.mockResolvedValue({ items: [], total: 0 });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetAllMocks(); });

  it.each([true, false])("authorizes Focus without building a discarded dashboard (World available: %s)", async available => {
    mocks.world.mockResolvedValue(available);
    if (!available) vi.stubEnv("CORGTEX_WORLD", undefined);
    const page = await open();
    expect(page.type).toBe(TaskFocus);
    expect(page.key).toBe("viewer");
    expect(page.props).toEqual({ workspaceId: "studio", base: "/en/workspaces/studio" });
    expect(mocks.brief).not.toHaveBeenCalled();
    expect(mocks.actions).not.toHaveBeenCalled();
    expect(mocks.focus).toHaveBeenCalledExactlyOnceWith(actor, "studio");
  });

  it("pins one agent question without falling back to the default task or another selection", async () => {
    const query = { focus: "1", question: "step-1" };
    const page = await open(query);
    expect(page.type).toBe(QuestionFocus);
    expect(page.props).toMatchObject({ stepId: "step-1", memberId: "viewer" });
    expect(mocks.brief).not.toHaveBeenCalled();
    for (const conflict of [{ pick: "a" }, { action: "a" }, { batchId: "a" }, { question: ["a", "b"] }, { focus: "0" }]) {
      await expect(open({ ...query, ...conflict })).rejects.toThrow("not found");
    }
    mocks.world.mockResolvedValue(false);
    await expect(open(query)).rejects.toThrow("not found");
  });

  it("honors a selected task only when World is available", async () => {
    const query = { focus: "1", action: "task-99" };
    expect((await open(query)).props.initialAction).toBe("task-99");
    mocks.world.mockResolvedValue(false);
    const generic = await open(query);
    expect(generic.type).toBe(TaskFocus);
    expect(generic.props.initialAction).toBeUndefined();
    expect(mocks.brief).not.toHaveBeenCalled();
    expect(mocks.actions).not.toHaveBeenCalled();
  });

  it("restores an explicit queue choice independently of World without accepting ambiguous targets", async () => {
    mocks.world.mockResolvedValue(false);
    const selection = { focus: "1", pick: "brief-2" };
    const page = await open(selection);
    expect(page.type).toBe(TaskFocus);
    expect(page.props.initialPick).toBe("brief-2");
    expect(page.props.initialAction).toBeUndefined();
    for (const bad of [{ pick: "" }, { pick: ["one", "two"] }, { pick: "../other" }, { action: "one" }, { batchId: "lot" }, { focus: "0" }]) {
      await expect(open({ ...selection, ...bad })).rejects.toThrow("not found");
    }
    expect(mocks.focus).toHaveBeenCalledOnce();
    expect(mocks.brief).not.toHaveBeenCalled();
  });

  it("opens an exact shipment only inside authorized Focus and preserves the flow page", async () => {
    const query = { focus: "1", batchId: "e5e8bdf7-2de6-4461-b981-d349c06d8051" };
    const page = await open({ ...query, flowPage: "12" });
    expect(page.type).toBe(DeliveryFocus);
    expect(page.props).toEqual({
      base: "/en/workspaces/studio", workspaceId: "studio", memberId: "viewer", batchId: query.batchId, flowPage: 12,
    });
    expect(mocks.focus).toHaveBeenCalledExactlyOnceWith(actor, "studio");
    expect((await open(query)).props.flowPage).toBe(1);
    expect((await open({ ...query, holdPage: "2" })).props.holdPage).toBe(2);
    mocks.world.mockResolvedValue(false);
    expect((await open(query)).type).toBe(TaskFocus);
    expect(mocks.brief).not.toHaveBeenCalled();
  });

  it("rejects malformed and ambiguous shipment links before opening any work", async () => {
    const batchId = "e5e8bdf7-2de6-4461-b981-d349c06d8051";
    for (const invalid of [
      { batchId: "" }, { batchId: "lot" }, { batchId: [batchId, batchId] }, { action: "task-99" },
      { focus: "0" }, { flowPage: "0" }, { flowPage: "1.2" }, { flowPage: "100001" }, { flowPage: ["1", "2"] },
      { holdPage: "0" }, { holdPage: "100001" }, { holdPage: ["1", "2"] },
    ]) await expect(open({ batchId, focus: "1", ...invalid })).rejects.toThrow("not found");
    expect(mocks.focus).not.toHaveBeenCalled();
    expect(mocks.brief).not.toHaveBeenCalled();
  });

  it("rejects lost membership instead of falling back to another view", async () => {
    mocks.focus.mockRejectedValue(new AppError(403, "NOT_A_MEMBER", "Membership required."));
    await expect(open()).rejects.toThrow("not found");
    expect(mocks.brief).not.toHaveBeenCalled();
    expect(mocks.actions).not.toHaveBeenCalled();
  });

  it("keeps profile setup, support denial and the operator's ordinary Today view", async () => {
    mocks.actor.mockResolvedValueOnce({ kind: "user", user: { displayName: null } });
    expect((await open()).type).toBe(ProfileName);
    mocks.actor.mockResolvedValueOnce({ kind: "user", user: { isSupportAccount: true, displayName: null } });
    await expect(open()).rejects.toThrow("not found");
    mocks.actor.mockResolvedValueOnce({ kind: "user", user: { globalRole: "OPERATOR", displayName: "Pat" } });
    expect((await open()).type).toBe(DayPanel);
    expect(mocks.focus).not.toHaveBeenCalled();
  });

  it("finds deliveries on the first visit without counting them as tasks or disclosing them on Team", async () => {
    mocks.roleWork.mockResolvedValue({ deliveries: { items: [{ id: "load" }], more: false } });
    const day = await open({ start: "welcome" });
    expect(day.type).toBe(DayPanel);
    expect(day.props.day).toMatchObject({ workTotal: 0, total: 0, deliveries: { items: [{ id: "load" }] } });
    expect((await open({ start: "1" })).type).toBe(StartWork);
    mocks.roleWork.mockClear();
    expect((await open({ trips: "3" }, "team")).props.day).not.toHaveProperty("deliveries");
    expect(mocks.roleWork).not.toHaveBeenCalled();
    await expect(open({ trips: "0" })).rejects.toThrow("not found");
  });

  it.each(["confirmed", "untracked"])("welcomes a dispatcher with only %s shipments", async section => {
    const history = { items: [{ id: "closed" }], more: false };
    mocks.roleWork.mockResolvedValue({ [section]: history });
    const day = await open({ start: "welcome" });
    expect(day.type).toBe(DayPanel);
    expect(day.props.day).toMatchObject({ workTotal: 0, total: 0, [section]: history });
    expect((await open({ start: "1" })).type).toBe(StartWork);
    expect((await open({ [section]: "2" }, "team")).props.day).not.toHaveProperty(section);
    await expect(open({ [section]: "100001" })).rejects.toThrow("not found");
  });

  it("opens the client desk on arrival even when no work is assigned to the new lead", async () => {
    const followup = { items: [{ id: "closed" }], more: false };
    mocks.roleWork.mockResolvedValue({ followup });
    const day = await open({ start: "welcome" });
    expect(day.type).toBe(DayPanel);
    expect(day.props.day).toMatchObject({ workTotal: 0, total: 0, followup });
    expect((await open({ start: "1" })).type).toBe(StartWork);
    expect((await open({ followup: "2" }, "team")).props.day).not.toHaveProperty("followup");
    await expect(open({ followup: "0" })).rejects.toThrow("not found");
  });

  it("opens existing client work on arrival while keeping explicit creation and Team separate", async () => {
    const requests = { items: [{ id: "review" }], more: false };
    mocks.roleWork.mockResolvedValue({ requests });
    const day = await open({ start: "welcome" });
    expect(day.type).toBe(DayPanel);
    expect(day.props.day).toMatchObject({ workTotal: 0, total: 0, requests });
    expect((await open({ start: "1" })).type).toBe(StartWork);
    expect((await open({ requests: "2" }, "team")).props.day).not.toHaveProperty("requests");
    await expect(open({ requests: "100001" })).rejects.toThrow("not found");
  });

  it("opens the current batch on arrival and retires the snapshot when it leaves the stage", async () => {
    const stock = { items: [{ id: "lot" }], more: false };
    mocks.roleWork.mockResolvedValue({ stock });
    const first = await open({ start: "welcome" });
    expect(first.type).toBe(DayPanel);
    expect(first.props.day).toMatchObject({ workTotal: 0, total: 0, stock });
    expect((await open({ start: "1" })).type).toBe(StartWork);
    expect((await open({ stock: "2" }, "team")).props.day).not.toHaveProperty("stock");
    await expect(open({ stock: "100001" })).rejects.toThrow("not found");
    mocks.roleWork.mockResolvedValue({ stock: null });
    expect((await open({})).props.day.revision).not.toBe(first.props.day.revision);
  });

  it("keeps a shift cancellation visible on a welcome visit without counting it as open work", async () => {
    vi.stubEnv("CORGTEX_PRACTICES", "1");
    const shiftStops = { items: [{ id: "earlier" }], more: false };
    mocks.brief.mockResolvedValue({ memberId: "viewer", total: 0, items: [], hasPeer: true, shiftStops });
    const day = await open({ start: "welcome" });
    expect(day.type).toBe(DayPanel);
    expect(day.props.day).toMatchObject({ total: 0, workTotal: 0, shiftStops });
    expect((await open({ start: "1" })).type).toBe(StartWork);
  });

  it.each(["votes", "consents"])("opens returning members’ %s without creating a new obligation", async section => {
    vi.stubEnv("CORGTEX_PRACTICES", "1");
    const votes = { items: [{ id: "pickup", phase: "DECLINED" }], more: false };
    mocks.brief.mockResolvedValue({ memberId: "viewer", total: 0, items: [], hasPeer: true, [section]: votes });
    const day = await open({ start: "welcome", [section]: "2" });
    expect(day.type).toBe(DayPanel);
    expect(day.props.day).toMatchObject({ total: 0, workTotal: 0, [section]: votes, pages: { [section]: 2 } });
    expect((await open({ start: "1" })).type).toBe(StartWork);
  });

  it("opens existing responsibilities on first entry and preserves explicit task creation", async () => {
    const first = { start: "welcome" };
    expect((await open(first)).type).toBe(StartWork);
    mocks.incoming.mockResolvedValue({ incoming: true, decisions: [] });
    const offered = await open(first);
    expect(offered.type).toBe(DayPanel);
    expect(offered.props.day).toMatchObject({ incomingHandoff: true, total: 0, workTotal: 0 });
    expect((await open({ start: "1" })).type).toBe(StartWork);
    mocks.incoming.mockResolvedValue({ incoming: false, decisions: [{ actionId: "covered", kind: "ACCEPT" }] });
    expect((await open(first)).type).toBe(DayPanel);
    mocks.incoming.mockResolvedValue(null);
    mocks.actions.mockResolvedValue({ items: [{ id: "A", title: "Check scope", status: "OPEN" }], total: 1 });
    expect((await open(first)).type).toBe(DayPanel);
    expect((await open({ start: "1" })).type).toBe(StartWork);
    mocks.actions.mockResolvedValue({ items: [], total: 0 });
    mocks.brief.mockResolvedValue({ memberId: "viewer", total: 1, items: [{ kind: "commitment" }], hasPeer: true });
    expect((await open(first)).type).toBe(DayPanel);
  });

  it("retains page validation, the Team dashboard and the Start work brief", async () => {
    await expect(open({ focus: "1", work: "0" })).rejects.toThrow("not found");
    expect((await open({ focus: "1" }, "team")).type).toBe(DayPanel);
    const start = await open({ start: "1" });
    expect(start.type).toBe(StartWork);
    expect(start.props.hasPeer).toBe(true);
    expect(mocks.focus).not.toHaveBeenCalled();
  });
});
