import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemberDayPage } from "./MemberDayPage";
import { TaskFocus } from "./TaskFocus";

const mocks = vi.hoisted(() => ({
  world: vi.fn(), focus: vi.fn(), readDay: vi.fn(),
}));

vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found"); } }));
vi.mock("next-intl/server", () => ({ getLocale: async () => "es" }));
vi.mock("@/lib/auth", () => ({ requirePageActor: async () => ({ kind: "user", user: { displayName: "Eli" } }) }));
vi.mock("@/lib/member-day", () => ({ dayPages: () => ({ page: 1, work: 1 }), readMemberDay: mocks.readDay }));
vi.mock("@corgtex/domain", () => ({
  canOpenWorld: mocks.world, requireFocusMember: mocks.focus, AppError: class extends Error {},
}));

async function open(action: string | string[]) {
  return MemberDayPage({
    params: Promise.resolve({ workspaceId: "work one" }),
    searchParams: Promise.resolve({ action, returnTo: "https://example.test/elsewhere" }),
  }, "today");
}

describe("World to Today", () => {
  beforeEach(() => {
    vi.stubGlobal("React", React);
    vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
    vi.stubEnv("CORGTEX_WORLD", "1");
    mocks.world.mockResolvedValue(true);
    mocks.focus.mockResolvedValue({ id: "viewer" });
    mocks.readDay.mockResolvedValue({ revision: "same" });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.clearAllMocks(); });

  it("opens an authorized Focus selection without reading the dashboard page or trusting a return URL", async () => {
    const page = await open("task-225");
    expect(page.type).toBe(TaskFocus);
    expect(page.props).toEqual({ initialAction: "task-225", workspaceId: "work one", base: "/es/workspaces/work%20one" });
    expect(mocks.focus).toHaveBeenCalledOnce();
    expect(mocks.readDay).not.toHaveBeenCalled();
  });

  it("rejects ambiguous or malformed selectors", async () => {
    for (const invalid of ["", "../task", ["one", "two"]]) await expect(open(invalid)).rejects.toThrow("not found");
    expect(mocks.focus).not.toHaveBeenCalled();
  });

  it("preserves the original Today route when World is unavailable", async () => {
    mocks.world.mockResolvedValue(false);
    expect((await open("task-225")).props).toMatchObject({ world: false });
    vi.stubEnv("CORGTEX_WORLD", undefined);
    expect((await open("task-225")).props).toMatchObject({ world: false });
    expect(mocks.focus).not.toHaveBeenCalled();
    expect(mocks.world).toHaveBeenCalledOnce();
  });
});
