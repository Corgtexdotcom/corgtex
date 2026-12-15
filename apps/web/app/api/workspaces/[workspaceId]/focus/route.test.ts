import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@corgtex/domain";
import { GET, PATCH } from "./route";

const mocks = vi.hoisted(() => ({
  membership: vi.fn(), session: vi.fn(), read: vi.fn(), move: vi.fn(), guard: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ resolveRequestActor: mocks.session }));
vi.mock("@/lib/demo-guard", () => ({ checkApiDemoGuard: mocks.guard }));
vi.mock("@corgtex/domain", () => ({
  requireWorkspaceMembership: mocks.membership, readActionFocus: mocks.read, setActionFocus: mocks.move,
  AppError: class AppError extends Error {
    constructor(readonly status: number, readonly code: string, message: string) { super(message); }
  },
}));
vi.mock("@corgtex/shared", () => ({
  env: { APP_URL: "https://community.example.test" }, isDatabaseUnavailableError: () => false,
}));
vi.mock("@corgtex/shared/telemetry-node", () => ({ captureErrorTelemetry: vi.fn() }));

const actor = { kind: "user", user: { id: "viewer" } };
const workspaceId = "studio";
const input = { actionId: "task", expectedVersion: 3, expectedUpdatedAt: "2026-01-09T12:00:00.000Z", placement: "REMIND" };
const url = "https://community.example.test/api/workspaces/studio/focus";
const ctx = { params: Promise.resolve({ workspaceId }) };

function patch(body: unknown = input, headers: Record<string, string> = {}) {
  return PATCH(new NextRequest(url, { method: "PATCH", body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...headers } }), ctx);
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue(actor);
  mocks.membership.mockResolvedValue({ id: "member" });
  mocks.read.mockResolvedValue({ now: "2026-01-09T12:00:00.000Z", canOrganize: true, items: [] });
  mocks.move.mockResolvedValue({ placement: "REMIND", remindAt: "2026-01-11T12:00:00.000Z" });
});

describe("the private Today queue", () => {
  it("uses only the authenticated identity and keeps returned state out of caches", async () => {
    const get = await GET(new NextRequest(url + "?memberId=other"), ctx);
    expect(get.status).toBe(200);
    expect(get.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.read).toHaveBeenCalledExactlyOnceWith(actor, workspaceId);
    const response = await patch();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.move).toHaveBeenCalledExactlyOnceWith(actor, workspaceId, input);
  });

  it("rejects forged identity, time, version, origin or shared task fields", async () => {
    for (const override of [{ memberId: "other" }, { workspaceId: "other" }, { remindAt: "tomorrow" },
      { expectedVersion: 0 }, { expectedUpdatedAt: null }, { placement: "COMPLETED" }, { priority: 1 }, { dueAt: null }]) {
      expect((await patch({ ...input, ...override })).status).toBe(400);
    }
    expect((await patch(input, { origin: "https://other.example.test" })).status).toBe(403);
    expect((await patch(input, { "content-type": "text/plain" })).status).toBe(400);
    expect(mocks.move).not.toHaveBeenCalled();
  });

  it("respects the demo guard, membership and stale action errors", async () => {
    mocks.guard.mockRejectedValueOnce(new AppError(403, "DEMO_MODE", "Read only."));
    expect((await patch()).status).toBe(403);
    expect(mocks.move).not.toHaveBeenCalled();
    mocks.membership.mockRejectedValueOnce(new AppError(403, "FORBIDDEN", "Unavailable."));
    expect((await GET(new NextRequest(url), ctx)).status).toBe(403);
    expect(mocks.read).not.toHaveBeenCalled();
    mocks.move.mockRejectedValueOnce(new AppError(409, "CONFLICT", "Already changed."));
    expect((await patch()).status).toBe(409);
  });
});
