import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HumanActor } from "@corgtex/shared";
import { dayPages, readMemberDay, workPageSize } from "./member-day";

const mocks = vi.hoisted(() => ({
  membership: vi.fn(), access: vi.fn(), brief: vi.fn(), actions: vi.fn(), incoming: vi.fn(), questions: vi.fn(),
}));
vi.mock("@corgtex/domain", () => ({
  AppError: class extends Error {
    constructor(public status: number, public code: string, message: string) { super(message); }
  },
  requireWorkspaceMembership: mocks.membership, resolveWorkspaceModuleAccess: mocks.access,
  getMemberBrief: mocks.brief, listActions: mocks.actions,
  readMemberHandoffs: mocks.incoming,
  readAgentQuestions: mocks.questions,
}));

const actor: HumanActor = { kind: "user", user: { id: "person", displayName: "Ari", email: "ari@example.test" } };
const first = { page: 1, work: 1 };
const pending = { id: "offer", version: 2, kind: "commitment", signal: "REPLY", terms: "Friday afternoon" };
const brief = { memberId: "member", now: "2032-01-01T00:00:00.000Z", total: 1, items: [pending], hasMore: false };
const task = { title: "Wednesday", id: "work", status: "OPEN", version: 1, dueAt: null, isPrivate: false };
const read = () => readMemberDay(actor, "studio", "today", first);
const changed = { status: 409, code: "SOURCE_CHANGED" };

beforeEach(() => {
  vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
  vi.stubEnv("CORGTEX_PRACTICES", "1");
  vi.stubEnv("CORGTEX_COMMITMENTS", "1");
  mocks.membership.mockResolvedValue({ id: "member", role: "CONTRIBUTOR" });
  mocks.access.mockResolvedValue({ actions: "read" });
  mocks.brief.mockResolvedValue(brief);
  mocks.actions.mockResolvedValue({ items: [task], total: 1 });
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

describe("member day paging", () => {
  it("includes only a visible local circle name in the revision and work list", async () => {
    const circle = { workspaceId: "studio", name: "North Quay", archivedAt: null, purposeMd: "Details" };
    const withCircle = (value: object | null) => mocks.actions.mockResolvedValue({ items: [{ ...task, circle: value }], total: 1 });
    withCircle(circle);
    const denied = await read();
    expect(denied.tasks[0]).not.toHaveProperty("circleName");
    mocks.access.mockResolvedValue({ actions: "read", circles: "read" });
    const allowed = await read();
    expect(allowed.tasks[0].circleName).toBe(circle.name);
    expect(JSON.stringify(allowed)).not.toContain("Details");
    expect(allowed.revision).not.toBe(denied.revision);
    for (const hidden of [null, { ...circle, workspaceId: "elsewhere" }, { ...circle, archivedAt: new Date() }]) {
      withCircle(hidden);
      expect((await read()).revision).toBe(denied.revision);
    }
  });

  it("uses positive, bounded page numbers and keeps work independent of signals", () => {
    expect(dayPages(undefined, null)).toEqual(first);
    expect(dayPages("3", "2")).toEqual({ page: 3, work: 2 });
    expect(dayPages("3", "2", { stops: "2", requests: "4" })).toEqual({ page: 3, work: 2, stops: 2, requests: 4 });
    expect(() => dayPages(null, null, { stops: "100001" })).toThrow();
    for (const invalid of ["", "0", "-1", "01", "1.1", "1e4", 2, "999999999", ["1"]]) {
      expect(() => dayPages(invalid, null)).toThrow();
      expect(() => dayPages(null, invalid)).toThrow();
    }
  });

  it("requires stable shift notices across reads and retires a stale personal snapshot", async () => {
    const before = await read();
    const shiftStops = { items: [{ id: "closed" }], more: false };
    mocks.brief.mockResolvedValue({ ...brief, shiftStops });
    expect((await read()).revision).not.toBe(before.revision);
    mocks.brief.mockResolvedValueOnce(brief);
    await expect(read()).rejects.toMatchObject(changed);
  });

  it.each(["votes", "consents"])("verifies the %s page and invalidates an in-flight change to the result", async section => {
    const pages = dayPages(null, null, { [section]: "2" });
    const fetch = () => readMemberDay(actor, "studio", "today", pages);
    const before = await fetch();
    expect(mocks.brief).toHaveBeenCalledWith(actor, "studio", expect.objectContaining({ [section]: 2 }));
    mocks.brief.mockResolvedValue({ ...brief, [section]: { items: [{ id: "east", phase: "ACTIVE" }], more: false } });
    expect((await fetch()).revision).not.toBe(before.revision);
    mocks.brief.mockResolvedValueOnce(brief);
    await expect(fetch()).rejects.toMatchObject(changed);
    expect(() => dayPages(null, null, { [section]: "100001" })).toThrow();
  });

  it("requests the current member's live work from its own selected page", async () => {
    const result = await readMemberDay(actor, "studio", "today", { page: 3, work: 2 });
    expect(mocks.brief).toHaveBeenCalledWith(actor, "studio",
      { view: "today", page: 3, commitments: true, practices: true });
    expect(mocks.actions).toHaveBeenCalledWith(actor, "studio", {
      assigneeMemberId: "member", statuses: ["OPEN", "IN_PROGRESS"],
      skip: workPageSize, take: workPageSize, sort: "due_asc",
    });
    expect(result.pages).toEqual({ page: 3, work: 2 });
  });
});

describe("member day combined reads", () => {
  it("skips unavailable conversations and rejects handoffs that change while reading assignments", async () => {
    mocks.brief.mockResolvedValue({ ...brief, items: [], total: 0 });
    mocks.access.mockResolvedValue({ actions: "read", members: "none" });
    expect(await read()).not.toHaveProperty("incomingHandoff");
    mocks.access.mockResolvedValue({ actions: "read", members: "read" });
    await readMemberDay(actor, "studio", "team", first);
    expect(mocks.incoming).not.toHaveBeenCalled();
    mocks.incoming.mockResolvedValueOnce({ incoming: true, decisions: [] }).mockResolvedValue(null);
    await expect(read()).rejects.toMatchObject(changed);
    expect(mocks.incoming).toHaveBeenCalledWith(actor, "studio", "member");
    mocks.incoming.mockResolvedValueOnce(null).mockResolvedValue({ incoming: true, decisions: [] });
    await expect(read()).rejects.toMatchObject(changed);
    mocks.incoming.mockResolvedValueOnce({ incoming: false, decisions: [{ assignedToMe: true }] })
      .mockResolvedValue({ incoming: false, decisions: [{ assignedToMe: false }] });
    await expect(read()).rejects.toMatchObject(changed);
  });

  it("revises a facilitator’s day after feedback without loading questions on Team or for contributors", async () => {
    mocks.brief.mockResolvedValue({ ...brief, items: [], total: 0 });
    await read();
    mocks.membership.mockResolvedValue({ id: "member", role: "FACILITATOR" });
    await readMemberDay(actor, "studio", "team", first);
    expect(mocks.questions).not.toHaveBeenCalled();
    mocks.questions.mockResolvedValueOnce({ items: [{ stepId: "checkpoint" }], more: false });
    const waiting = await read();
    expect(waiting.questions?.items[0].stepId).toBe("checkpoint");
    await readMemberDay(actor, "studio", "today", dayPages(null, null, { reviews: "2" }));
    expect(mocks.questions).toHaveBeenLastCalledWith(actor, "studio", "member", 2);
    expect(() => dayPages(null, null, { reviews: "100001" })).toThrow();
    expect((await read()).revision).not.toBe(waiting.revision);
  });

  it("only offers a start path to a human on Today, using the current roster and role", async () => {
    mocks.membership.mockResolvedValue({ id: "member", role: "ADMIN" });
    mocks.brief.mockResolvedValue({ ...brief, hasPeer: true, items: [], total: 0 });
    expect((await read()).starter).toEqual({ memberId: "member", admin: true, hasPeer: true });
    expect((await readMemberDay(actor, "studio", "team", first)).starter).toBeUndefined();
    expect((await readMemberDay({ ...actor, user: { ...actor.user, globalRole: "OPERATOR" } },
      "studio", "today", first)).starter).toBeUndefined();
  });

  it("does not suggest a shared workflow when the last peer leaves during the read", async () => {
    mocks.brief.mockResolvedValueOnce({ ...brief, hasPeer: true }).mockResolvedValue({ ...brief, hasPeer: false });
    await expect(read()).rejects.toMatchObject(changed);
    expect((await read()).starter).toEqual({ memberId: "member", admin: false, hasPeer: false });
  });

  it("denies disabled, support, operator and non-member requests before loading any work", async () => {
    vi.stubEnv("CORGTEX_MEMBER_HOME", undefined);
    await expect(read()).rejects.toMatchObject({ status: 404 });
    vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
    await expect(readMemberDay({ kind: "user", user: { ...actor.user, isSupportAccount: true } },
      "studio", "team", first)).rejects.toMatchObject({ status: 404 });
    await expect(readMemberDay({ kind: "agent", authProvider: "bootstrap", label: "bot" },
      "studio", "today", first)).rejects.toMatchObject({ status: 404 });
    expect(mocks.membership).not.toHaveBeenCalled();
    for (const identity of [null, { id: "global-operator" }]) {
      mocks.membership.mockResolvedValueOnce(identity);
      await expect(read()).rejects.toMatchObject({ status: 403 });
    }
    expect(mocks.brief).not.toHaveBeenCalled();
    expect(mocks.actions).not.toHaveBeenCalled();
  });

  it("checks module access and respects independently disabled sources", async () => {
    for (const levels of [{}, { actions: "none" }]) {
      mocks.access.mockResolvedValueOnce(levels);
      await expect(read()).rejects.toMatchObject({ status: 403 });
    }
    expect(mocks.brief).not.toHaveBeenCalled();
    expect(mocks.actions).not.toHaveBeenCalled();
    vi.stubEnv("CORGTEX_PRACTICES", "0");
    vi.stubEnv("CORGTEX_COMMITMENTS", "0");
    mocks.brief.mockResolvedValue({ ...brief, total: 0, items: [] });
    await read();
    expect(mocks.brief).toHaveBeenCalledWith(actor, "studio", {
      view: "today", page: 1, practices: false, commitments: false,
    });
  });

  it("never releases direct offers into the shared handoff", async () => {
    await expect(readMemberDay(actor, "studio", "team", first)).rejects.toMatchObject(changed);
    expect(mocks.brief).toHaveBeenCalledWith(actor, "studio", expect.objectContaining({ commitments: false }));
  });

  it("rejects a different member on either side of the work read", async () => {
    const wrong = { ...brief, memberId: "other-member" };
    mocks.brief.mockResolvedValueOnce(wrong);
    await expect(read()).rejects.toMatchObject(changed);
    expect(mocks.actions).not.toHaveBeenCalled();
    mocks.brief.mockResolvedValueOnce(brief).mockResolvedValueOnce(wrong);
    await expect(read()).rejects.toMatchObject(changed);
  });

  it("detects acceptance, replacement and off-page count changes during the work read", async () => {
    for (const following of [
      { ...brief, total: 0, items: [] },
      { ...brief, items: [{ ...pending, version: 3, terms: "Saturday" }] },
      { ...brief, total: 2 },
    ]) {
      mocks.brief.mockResolvedValueOnce(brief).mockResolvedValueOnce(following);
      await expect(read()).rejects.toMatchObject(changed);
    }
  });

  it("never substitutes zero or exposes unexpected drafts when a source cannot be trusted", async () => {
    const failure = new Error("Temporary read failure");
    mocks.actions.mockRejectedValueOnce(failure);
    await expect(read()).rejects.toBe(failure);
    mocks.brief.mockResolvedValueOnce(brief).mockRejectedValueOnce(failure);
    await expect(read()).rejects.toBe(failure);
    for (const item of [{ ...task, status: "DRAFT" }, { ...task, isPrivate: true }, { ...task, status: "COMPLETED" }]) {
      mocks.actions.mockResolvedValueOnce({ items: [item], total: 1 });
      await expect(read()).rejects.toMatchObject(changed);
    }
  });

  it("binds verification to the displayed data and viewer, excluding the clock and unnecessary fields", async () => {
    mocks.actions.mockResolvedValue({ items: [{
      ...task, bodyMd: "Internal text", assigneeMember: { isActive: true, user: { displayName: actor.user.email } },
    }], total: 1 });
    const initial = await read();
    expect(initial.tasks[0].owner).toBeNull();
    expect(JSON.stringify(initial)).not.toMatch(/example.test|Internal text/);
    mocks.brief.mockResolvedValue({ ...brief, now: "2032-01-02T00:00:00.000Z" });
    expect((await read()).revision).toBe(initial.revision);
    mocks.actions.mockResolvedValueOnce({ items: [{ ...task, version: 2 }], total: 1 });
    expect((await read()).revision).not.toBe(initial.revision);
    mocks.membership.mockResolvedValue({ id: "another", role: "CONTRIBUTOR" });
    mocks.brief.mockResolvedValue({ ...brief, memberId: "another" });
    expect((await read()).revision).not.toBe(initial.revision);
  });
});
